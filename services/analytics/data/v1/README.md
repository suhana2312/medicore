# Synthetic Clinical Dataset v1.0.0

- **Provenance**: 100% synthetic records created for MediCore Assessment 05 & 06. Zero real PHI.
- **Transformation steps**:
  1. Strict CSV row parsing and typed validation.
  2. Unit allowlist validation (`BMP-K`: `mmol/L`, `LDL`: `mg/dL`, `HBA1C`: `%`).
  3. Reference range validation and operational flag assignment (`normal`/`low`/`high`/`critical`).
  4. Duplicate record detection & idempotent deduplication (`appointment_id` / `lab_order_id`).
  5. Malformed or missing rows quarantined to the Dead-Letter Queue (DLQ) with structured error codes.
  6. Deterministic chunking + 16-dim vector embeddings for RAG pipeline indexing.
- **Known Limitations**: Small synthetic fixture intentionally contains duplicate and malformed rows (`APPT-BAD`, `LAB-BAD-UNIT`, `LAB-MISSING`) to prove error-handling and resumability. Never use for medical diagnosis or treatment decisions.
