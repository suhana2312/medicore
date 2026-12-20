"""
Small correctness & throughput benchmark for MediCore Python data pipeline (Assessment 05).
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from app.pipeline import process_datasets

DATA_DIR = ROOT / "data" / "v1"


def main() -> None:
    iterations = 50
    t0 = time.perf_counter()
    last_report = None
    for _ in range(iterations):
        _, _, _, last_report = process_datasets(DATA_DIR / "appointments.csv", DATA_DIR / "lab_results.csv")
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    print(
        json.dumps(
            {
                "iterations": iterations,
                "totalMs": round(elapsed_ms, 2),
                "avgRunMs": round(elapsed_ms / iterations, 3),
                "validAppointmentsPerRun": last_report.appointments_valid if last_report else 0,
                "validLabsPerRun": last_report.labs_valid if last_report else 0,
                "dlqPerRun": (last_report.appointments_dlq + last_report.labs_dlq) if last_report else 0,
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
