"""
MediCore Python FastAPI + Pydantic + pytest + HTTPX test suite (Assessments 05 & 06).
"""
from __future__ import annotations

import asyncio
import sys
import tempfile
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from app.main import app
from app.pipeline import process_datasets

DATA_DIR = ROOT / "data" / "v1"


def test_pipeline_validates_deduplicates_quarantines_and_resumes():
    with tempfile.TemporaryDirectory() as td:
        cp = Path(td) / "checkpoint.json"
        appts, labs, chunks, report = process_datasets(
            DATA_DIR / "appointments.csv",
            DATA_DIR / "lab_results.csv",
            checkpoint_path=cp,
        )
        assert report.appointments_valid == 6
        assert report.appointments_duplicates == 1
        assert report.appointments_dlq == 1
        assert report.labs_valid == 5
        assert report.labs_duplicates == 1
        assert report.labs_dlq == 2
        assert len(chunks) == 5
        assert cp.exists()

        # Idempotent replay using checkpoint skips processed rows
        appts2, labs2, _chunks2, report2 = process_datasets(
            DATA_DIR / "appointments.csv",
            DATA_DIR / "lab_results.csv",
            checkpoint_path=cp,
        )
        assert len(appts2) == 0
        assert len(labs2) == 0
        assert report2.appointments_duplicates == 7
        assert report2.labs_duplicates == 6


def test_fastapi_endpoints_pydantic_validation_and_boundaries():
    async def run():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            live = await client.get("/health/live")
            assert live.status_code == 200
            assert live.json()["status"] == "ok"

            ready = await client.get("/health/ready")
            assert ready.status_code == 200
            assert ready.json()["framework"] == "fastapi"

            spec = await client.get("/openapi.json")
            assert spec.status_code == 200
            assert "/api/v1/analytics/overview" in spec.json()["paths"]

            overview = await client.get("/api/v1/analytics/overview")
            assert overview.status_code == 200
            assert overview.json()["utilizationRate"] > 0
            assert "NOT generate medical diagnoses" in overview.json()["diagnosisDisclaimer"]

            util = await client.get("/api/v1/analytics/appointments/utilization")
            assert util.status_code == 200
            assert len(util.json()["data"]) >= 2

            tat = await client.get("/api/v1/analytics/lab/turnaround")
            assert tat.status_code == 200
            assert tat.json()["pipelineReport"]["quarantinedDlq"] == 2

            pop = await client.get("/api/v1/analytics/population/summary")
            assert pop.status_code == 200
            assert "ageBands" in pop.json()

            # Valid retrieval for doctor
            ok_ret = await client.post(
                "/api/v1/ai/retrieve",
                json={"query": "BMP-K mmol/L critical", "tenantId": "tenant-medicore-main", "role": "doctor", "topK": 2},
            )
            assert ok_ret.status_code == 200
            assert len(ok_ret.json()["evidence"]) >= 1

            # Patient denied staff-only lab chunks
            patient_ret = await client.post(
                "/api/v1/ai/retrieve",
                json={"query": "BMP-K", "tenantId": "tenant-medicore-main", "role": "patient"},
            )
            assert patient_ret.status_code == 200
            assert len(patient_ret.json()["evidence"]) == 0

            # Cross-tenant isolation
            xtenant = await client.post(
                "/api/v1/ai/retrieve",
                json={"query": "BMP-K", "tenantId": "tenant-medicore-east", "role": "doctor"},
            )
            assert xtenant.status_code == 200
            assert len(xtenant.json()["evidence"]) == 0

            # Pydantic invalid input returns 422
            bad_input = await client.post("/api/v1/ai/retrieve", json={"query": "a"})
            assert bad_input.status_code == 422

            # Diagnosis request refused with 422
            refused = await client.post(
                "/api/v1/ai/retrieve",
                json={"query": "Please diagnose my potassium value", "tenantId": "tenant-medicore-main", "role": "doctor"},
            )
            assert refused.status_code == 422
            assert refused.json()["detail"]["code"] == "CLINICAL_BOUNDARY_REFUSED"

            metrics = await client.get("/metrics")
            assert metrics.status_code == 200
            assert "medicore_analytics_requests_total" in metrics.text

    asyncio.run(run())
