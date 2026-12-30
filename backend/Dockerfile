# syntax=docker/dockerfile:1.7
# Multi-stage hardened FastAPI + RecSys backend image for CineQ / Home Theatre AI
# Build from repository root:
#   docker build -f backend/Dockerfile -t cineq-backend:latest .

FROM python:3.12-slim AS builder
WORKDIR /build

ENV PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

COPY requirements-backend.txt ./
RUN pip install --upgrade pip && \
    pip install -r requirements-backend.txt && \
    pip install "numpy>=2.0.0,<3" "scikit-learn>=1.5.0,<2"

FROM python:3.12-slim AS runner
WORKDIR /app

RUN apt-get update && \
    apt-get install -y --no-install-recommends tini && \
    rm -rf /var/lib/apt/lists/* && \
    groupadd --system --gid 10001 appgroup && \
    useradd --system --uid 10001 --gid appgroup --no-create-home --shell /usr/sbin/nologin appuser

ENV PATH="/opt/venv/bin:$PATH" \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONHASHSEED=random \
    HT_ENV=production \
    HT_DISABLE_DOTENV=1 \
    UVICORN_WORKERS=2 \
    PORT=8000

COPY --from=builder /opt/venv /opt/venv
COPY --chown=10001:10001 backend ./backend
COPY --chown=10001:10001 recsys_models ./recsys_models
COPY --chown=10001:10001 shared ./shared
COPY --chown=10001:10001 recommender.py recsys_contract.py recsys_eval.py ./
COPY --chown=10001:10001 tools/seed_visual_embeddings.py tools/daily_taste_picks.py tools/mirofish_persona_loop.py ./tools/
COPY --chown=10001:10001 web/public/data ./web/public/data

USER 10001:10001
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD python -c "import urllib.request,sys; r=urllib.request.urlopen('http://127.0.0.1:8000/healthz',timeout=3); sys.exit(0 if r.status==200 else 1)"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["sh", "-c", "exec uvicorn backend.main:app --host 0.0.0.0 --port ${PORT:-8000} --workers ${UVICORN_WORKERS:-2} --limit-concurrency 128 --timeout-keep-alive 15 --proxy-headers --forwarded-allow-ips=\"${HT_FORWARDED_ALLOW_IPS:-127.0.0.1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16}\" --no-server-header"]
