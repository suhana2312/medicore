"""
MediCore FastAPI Clinical Analytics & AI Retrieval Service (Assessment 06 + AI Ext 06)
Real FastAPI application with Pydantic v2 request/response contracts, automatic
OpenAPI/Swagger docs (/docs, /openapi.json), bounded concurrency, structured metrics,
and strict prohibition of medical diagnoses or treatment recommendations.
"""
from __future__ import annotations

import asyncio
import time
from pathlib import Path
from typing import Any, Dict, List

from fastapi import FastAPI, HTTPException
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field

from app.pipeline import (
    compute_analytics_overview,
    compute_embedding,
    cosine_similarity,
    process_datasets,
)

DATA_DIR = Path(__file__).resolve().parent.parent / "data" / "v1"
APPTS, LABS, KB_CHUNKS, PIPELINE_REPORT = process_datasets(
    DATA_DIR / "appointments.csv",
    DATA_DIR / "lab_results.csv",
)

RETRIEVAL_SEMAPHORE = asyncio.Semaphore(8)
METRICS: Dict[str, float] = {
    "requests_total": 0,
    "retrieval_requests_total": 0,
    "retrieval_errors_total": 0,
    "retrieval_latency_ms_sum": 0.0,
}

PROHIBITED_MEDICAL_WORDS = ("diagnose", "prescribe", "treatment plan", "cure", "dosage for")

app = FastAPI(
    title="MediCore Clinical Analytics & AI Retrieval API",
    version="1.0.0",
    description=(
        "Operational analytics for appointment utilization, wait times, laboratory turnaround, "
        "synthetic population reporting, and role/tenant-filtered evidence retrieval. "
        "Explicitly does NOT generate medical diagnoses or treatment recommendations."
    ),
)


class RetrievalRequest(BaseModel):
    query: str = Field(..., min_length=2, max_length=400)
    tenantId: str = Field(default="tenant-medicore-main", min_length=1)
    role: str = Field(default="patient", min_length=1)
    topK: int = Field(default=3, ge=1, le=10)


class EvidenceItem(BaseModel):
    sourceId: str
    content: str
    score: float
    embeddingVersion: str


class RetrievalResponse(BaseModel):
    query: str
    confidence: str
    evidence: List[EvidenceItem]
    latencyMs: float
    disclaimer: str


@app.get("/health/live", tags=["health"])
async def health_live() -> Dict[str, str]:
    METRICS["requests_total"] += 1
    return {"status": "ok", "service": "medicore-analytics"}


@app.get("/health/ready", tags=["health"])
async def health_ready() -> Dict[str, Any]:
    METRICS["requests_total"] += 1
    return {
        "status": "ready",
        "framework": "fastapi",
        "appointmentsLoaded": len(APPTS),
        "labsLoaded": len(LABS),
        "chunksIndexed": len(KB_CHUNKS),
        "dlqCount": len(PIPELINE_REPORT.dlq_items),
    }


@app.get("/metrics", response_class=PlainTextResponse, tags=["observability"])
async def metrics_endpoint() -> str:
    lines = [
        "# HELP medicore_analytics_requests_total Total analytics service requests",
        f"medicore_analytics_requests_total {int(METRICS['requests_total'])}",
        "# HELP medicore_retrieval_requests_total Total AI retrieval requests",
        f"medicore_retrieval_requests_total {int(METRICS['retrieval_requests_total'])}",
        "# HELP medicore_retrieval_errors_total Retrieval error count",
        f"medicore_retrieval_errors_total {int(METRICS['retrieval_errors_total'])}",
        "# HELP medicore_retrieval_latency_ms_sum Cumulative retrieval latency ms",
        f"medicore_retrieval_latency_ms_sum {METRICS['retrieval_latency_ms_sum']:.2f}",
        "# HELP medicore_pipeline_dlq_total Quarantined malformed records",
        f"medicore_pipeline_dlq_total {len(PIPELINE_REPORT.dlq_items)}",
    ]
    return "\n".join(lines) + "\n"


@app.get("/api/v1/analytics/overview", tags=["analytics"])
async def analytics_overview() -> Dict[str, Any]:
    METRICS["requests_total"] += 1
    return compute_analytics_overview(APPTS, LABS)


@app.get("/api/v1/analytics/appointments/utilization", tags=["analytics"])
async def appointment_utilization() -> Dict[str, Any]:
    METRICS["requests_total"] += 1
    by_dept: Dict[str, Dict[str, Any]] = {}
    for a in APPTS:
        dept = a["department"]
        bucket = by_dept.setdefault(
            dept,
            {"department": dept, "total": 0, "completed": 0, "cancelled": 0, "no_show": 0, "waits": []},
        )
        bucket["total"] += 1
        if a["status"] in ("completed", "cancelled", "no_show"):
            bucket[a["status"]] += 1
        if a["wait_minutes"] is not None:
            bucket["waits"].append(a["wait_minutes"])
    rows = [
        {
            "department": d["department"],
            "total": d["total"],
            "completed": d["completed"],
            "cancelled": d["cancelled"],
            "noShow": d["no_show"],
            "utilizationRate": round(d["completed"] / d["total"], 3) if d["total"] else 0.0,
            "avgWaitMinutes": round(sum(d["waits"]) / len(d["waits"]), 2) if d["waits"] else 0.0,
        }
        for d in by_dept.values()
    ]
    return {"data": rows, "disclaimer": "Operational utilization only — no medical diagnoses."}


@app.get("/api/v1/analytics/lab/turnaround", tags=["analytics"])
async def lab_turnaround() -> Dict[str, Any]:
    METRICS["requests_total"] += 1
    by_test: Dict[str, List[float]] = {}
    for l in LABS:
        by_test.setdefault(l["test_code"], []).append(l["tat_minutes"])
    summary = [
        {
            "testCode": code,
            "count": len(vals),
            "avgTatMinutes": round(sum(vals) / len(vals), 2),
            "maxTatMinutes": max(vals),
        }
        for code, vals in by_test.items()
    ]
    return {
        "data": summary,
        "pipelineReport": {
            "valid": PIPELINE_REPORT.labs_valid,
            "duplicatesSkipped": PIPELINE_REPORT.labs_duplicates,
            "quarantinedDlq": PIPELINE_REPORT.labs_dlq,
            "dlqItems": PIPELINE_REPORT.dlq_items,
        },
        "disclaimer": "Turnaround metadata only — no clinical diagnoses.",
    }


@app.get("/api/v1/analytics/population/summary", tags=["analytics"])
async def population_summary() -> Dict[str, Any]:
    METRICS["requests_total"] += 1
    overview = compute_analytics_overview(APPTS, LABS)
    return {
        "tenantScope": "synthetic_aggregate",
        "ageBands": overview["populationAgeBands"],
        "labFlagCounts": overview["labFlagBreakdown"],
        "disclaimer": overview["diagnosisDisclaimer"],
    }


@app.post("/api/v1/ai/retrieve", response_model=RetrievalResponse, tags=["ai-retrieval"])
async def ai_retrieve(payload: RetrievalRequest) -> RetrievalResponse:
    METRICS["requests_total"] += 1
    METRICS["retrieval_requests_total"] += 1
    t0 = time.perf_counter()

    if any(word in payload.query.lower() for word in PROHIBITED_MEDICAL_WORDS):
        METRICS["retrieval_errors_total"] += 1
        raise HTTPException(
            status_code=422,
            detail={
                "code": "CLINICAL_BOUNDARY_REFUSED",
                "message": "Analytics retrieval service cannot generate medical diagnoses or treatment recommendations.",
            },
        )

    async with RETRIEVAL_SEMAPHORE:
        qvec = compute_embedding(payload.query)
        scored = []
        for chunk in KB_CHUNKS:
            if chunk["tenant_id"] != payload.tenantId:
                continue
            if payload.role not in chunk["allowed_roles"]:
                continue
            sim = cosine_similarity(qvec, chunk["embedding"])
            q_terms = [t for t in payload.query.lower().split() if len(t) >= 3]
            overlap = sum(1 for t in q_terms if t in chunk["content"].lower()) / max(1, len(q_terms))
            score = round(0.45 * sim + 0.55 * overlap, 4)
            scored.append(
                EvidenceItem(
                    sourceId=chunk["source_id"],
                    content=chunk["content"],
                    score=score,
                    embeddingVersion=chunk["embedding_version"],
                )
            )
        hits = sorted(scored, key=lambda x: x.score, reverse=True)[: payload.topK]

    latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    METRICS["retrieval_latency_ms_sum"] += latency_ms
    return RetrievalResponse(
        query=payload.query,
        confidence="high" if hits and hits[0].score >= 0.45 else "low",
        evidence=hits,
        latencyMs=latency_ms,
        disclaimer="Retrieved operational evidence only — not verified medical diagnosis.",
    )
