"""
MediCore Clinical Data & AI Knowledge Pipeline (Assessment 05 + AI Extension 05)
Validates synthetic lab & appointment datasets, checks units & reference ranges,
deduplicates idempotently, quarantines malformed rows to DLQ, produces resumable
checkpoints, chunks & embeds approved records, and computes operational reports.
"""
from __future__ import annotations

import csv
import hashlib
import json
import math
import time
from dataclasses import dataclass, field, asdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

ALLOWED_UNITS: Dict[str, str] = {
    "BMP-K": "mmol/L",
    "LDL": "mg/dL",
    "HBA1C": "%",
    "GLU": "mg/dL",
}

EMBEDDING_DIM = 16
EMBEDDING_VERSION = "deterministic-py-v1"


def parse_iso_utc(value: str) -> datetime:
    if not value or not value.strip():
        raise ValueError("EMPTY_TIMESTAMP")
    normalized = value.strip().replace("Z", "+00:00")
    dt = datetime.fromisoformat(normalized)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def compute_embedding(text: str, dim: int = EMBEDDING_DIM) -> List[float]:
    vec = [0.0] * dim
    tokens = [t for t in "".join(ch.lower() if ch.isalnum() else " " for ch in text).split() if len(t) >= 2]
    if not tokens:
        return vec
    for tok in tokens:
        digest = hashlib.sha256(tok.encode("utf-8")).hexdigest()
        for i in range(dim):
            byte_val = int(digest[(i * 2) % 60 : ((i * 2) % 60) + 2], 16)
            vec[i] += (byte_val / 127.5) - 1.0
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [round(v / norm, 6) for v in vec]


def cosine_similarity(a: List[float], b: List[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    if na == 0.0 or nb == 0.0:
        return 0.0
    return dot / (na * nb)


@dataclass
class DlqRecord:
    source: str
    row_number: int
    reason: str
    raw_id: str


@dataclass
class PipelineReport:
    appointments_valid: int = 0
    appointments_duplicates: int = 0
    appointments_dlq: int = 0
    labs_valid: int = 0
    labs_duplicates: int = 0
    labs_dlq: int = 0
    chunks_indexed: int = 0
    processing_ms: float = 0.0
    dlq_items: List[Dict[str, Any]] = field(default_factory=list)


def evaluate_lab_flag(val: float, ref_low: float, ref_high: float) -> str:
    if val < ref_low * 0.8 or val > ref_high * 1.2:
        return "critical"
    if val < ref_low:
        return "low"
    if val > ref_high:
        return "high"
    return "normal"


def process_datasets(
    appointments_csv: Path,
    labs_csv: Path,
    checkpoint_path: Optional[Path] = None,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], List[Dict[str, Any]], PipelineReport]:
    t0 = time.perf_counter()
    report = PipelineReport()
    valid_appts: List[Dict[str, Any]] = []
    valid_labs: List[Dict[str, Any]] = []
    kb_chunks: List[Dict[str, Any]] = []

    seen_appts = set()
    seen_labs = set()

    if checkpoint_path and checkpoint_path.exists():
        cp = json.loads(checkpoint_path.read_text(encoding="utf-8"))
        seen_appts.update(cp.get("seen_appts", []))
        seen_labs.update(cp.get("seen_labs", []))

    # 1. Process appointments CSV
    with appointments_csv.open("r", encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        for idx, row in enumerate(reader, start=2):
            appt_id = (row.get("appointment_id") or "").strip()
            if not appt_id:
                report.appointments_dlq += 1
                report.dlq_items.append(asdict(DlqRecord("appointments", idx, "MISSING_APPOINTMENT_ID", "")))
                continue
            if appt_id in seen_appts:
                report.appointments_duplicates += 1
                continue
            try:
                starts_at = parse_iso_utc(row.get("starts_at", ""))
                ends_at = parse_iso_utc(row.get("ends_at", ""))
                if ends_at <= starts_at:
                    raise ValueError("END_BEFORE_START")
                wait_minutes: Optional[float] = None
                if (row.get("checked_in_at") or "").strip() and (row.get("started_at") or "").strip():
                    chk = parse_iso_utc(row["checked_in_at"])
                    st = parse_iso_utc(row["started_at"])
                    wait_minutes = max(0.0, round((st - chk).total_seconds() / 60.0, 2))
                duration_minutes = round((ends_at - starts_at).total_seconds() / 60.0, 2)
                seen_appts.add(appt_id)
                valid_appts.append(
                    {
                        "appointment_id": appt_id,
                        "tenant_id": (row.get("tenant_id") or "").strip(),
                        "department": (row.get("department") or "Unknown").strip(),
                        "provider_id": (row.get("provider_id") or "").strip(),
                        "status": (row.get("status") or "scheduled").strip(),
                        "duration_minutes": duration_minutes,
                        "wait_minutes": wait_minutes,
                        "age_band": (row.get("age_band") or "unknown").strip(),
                    }
                )
                report.appointments_valid += 1
            except Exception as exc:
                report.appointments_dlq += 1
                report.dlq_items.append(asdict(DlqRecord("appointments", idx, str(exc), appt_id)))

    # 2. Process labs CSV
    with labs_csv.open("r", encoding="utf-8", newline="") as f:
        reader = csv.DictReader(f)
        for idx, row in enumerate(reader, start=2):
            order_id = (row.get("lab_order_id") or "").strip()
            if not order_id:
                report.labs_dlq += 1
                report.dlq_items.append(asdict(DlqRecord("labs", idx, "MISSING_LAB_ORDER_ID", "")))
                continue
            if order_id in seen_labs:
                report.labs_duplicates += 1
                continue
            try:
                test_code = (row.get("test_code") or "").strip().upper()
                unit = (row.get("unit") or "").strip()
                if test_code in ALLOWED_UNITS and unit != ALLOWED_UNITS[test_code]:
                    raise ValueError(f"INVALID_UNIT:{unit}_EXPECTED_{ALLOWED_UNITS[test_code]}")
                val_raw = (row.get("value") or "").strip()
                if not val_raw:
                    raise ValueError("MISSING_LAB_VALUE")
                val = float(val_raw)
                ref_low = float((row.get("ref_low") or "0").strip())
                ref_high = float((row.get("ref_high") or "0").strip())
                if ref_high <= ref_low:
                    raise ValueError("INVALID_REFERENCE_RANGE")
                ordered_at = parse_iso_utc(row.get("ordered_at", ""))
                verified_at = parse_iso_utc(row.get("verified_at", ""))
                tat_minutes = max(0.0, round((verified_at - ordered_at).total_seconds() / 60.0, 2))
                flag = evaluate_lab_flag(val, ref_low, ref_high)
                seen_labs.add(order_id)
                rec = {
                    "lab_order_id": order_id,
                    "tenant_id": (row.get("tenant_id") or "").strip(),
                    "test_code": test_code,
                    "value": val,
                    "unit": unit,
                    "ref_low": ref_low,
                    "ref_high": ref_high,
                    "abnormal_flag": flag,
                    "tat_minutes": tat_minutes,
                    "age_band": (row.get("age_band") or "unknown").strip(),
                }
                valid_labs.append(rec)
                report.labs_valid += 1

                # Build embedded chunk for AI knowledge retrieval
                content = (
                    f"Synthetic lab record {order_id} ({test_code}) value {val} {unit} "
                    f"reference {ref_low}-{ref_high} {unit}, flag {flag}, turnaround {tat_minutes} min."
                )
                kb_chunks.append(
                    {
                        "source_id": order_id,
                        "tenant_id": rec["tenant_id"],
                        "allowed_roles": ["admin", "doctor", "nurse", "lab_tech"],
                        "content": content,
                        "embedding": compute_embedding(content),
                        "embedding_version": EMBEDDING_VERSION,
                    }
                )
                report.chunks_indexed += 1
            except Exception as exc:
                report.labs_dlq += 1
                report.dlq_items.append(asdict(DlqRecord("labs", idx, str(exc), order_id)))

    if checkpoint_path:
        checkpoint_path.parent.mkdir(parents=True, exist_ok=True)
        checkpoint_path.write_text(
            json.dumps({"seen_appts": sorted(seen_appts), "seen_labs": sorted(seen_labs)}, indent=2),
            encoding="utf-8",
        )

    report.processing_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    return valid_appts, valid_labs, kb_chunks, report


def compute_analytics_overview(appts: List[Dict[str, Any]], labs: List[Dict[str, Any]]) -> Dict[str, Any]:
    total_appts = len(appts)
    completed = sum(1 for a in appts if a["status"] == "completed")
    cancelled = sum(1 for a in appts if a["status"] == "cancelled")
    no_shows = sum(1 for a in appts if a["status"] == "no_show")
    waits = [a["wait_minutes"] for a in appts if a["wait_minutes"] is not None]
    tats = [l["tat_minutes"] for l in labs]
    flags: Dict[str, int] = {}
    age_bands: Dict[str, int] = {}
    for l in labs:
        flags[l["abnormal_flag"]] = flags.get(l["abnormal_flag"], 0) + 1
    for a in appts:
        age_bands[a["age_band"]] = age_bands.get(a["age_band"], 0) + 1

    return {
        "utilizationRate": round(completed / total_appts, 3) if total_appts else 0.0,
        "appointmentsTotal": total_appts,
        "appointmentsCompleted": completed,
        "appointmentsCancelled": cancelled,
        "appointmentsNoShow": no_shows,
        "avgWaitMinutes": round(sum(waits) / len(waits), 2) if waits else 0.0,
        "maxWaitMinutes": max(waits) if waits else 0.0,
        "labOrdersTotal": len(labs),
        "avgLabTurnaroundMinutes": round(sum(tats) / len(tats), 2) if tats else 0.0,
        "labFlagBreakdown": flags,
        "populationAgeBands": age_bands,
        "diagnosisDisclaimer": "Operational reporting only. Does NOT generate medical diagnoses or treatment recommendations.",
    }
