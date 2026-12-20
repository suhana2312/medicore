# Non-root Dockerfile for MediCore Python Analytics & AI Service
FROM python:3.12-slim AS runner
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
RUN groupadd -r medicore && useradd -r -g medicore medicore
COPY services/analytics/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt
COPY services/analytics/app ./app
COPY services/analytics/data ./data
USER medicore
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health/live')" || exit 1
CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
