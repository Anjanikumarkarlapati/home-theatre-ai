# syntax=docker/dockerfile:1.7
# Dedicated hardened worker image: CineQ Catalog Freshness & Visual-Still Index Sync
# Zero inbound network ports; runs scheduled CronJob tasks under non-root UID 10001.
# Build from repository root:
#   docker build -f services/catalog-sync/Dockerfile -t cineq-catalog-sync:v1.0.0 .

FROM python:3.12-slim AS builder
WORKDIR /build

ENV PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

COPY requirements-backend.txt ./
RUN pip install --upgrade pip && \
    pip install -r requirements-backend.txt && \
    pip install "numpy>=2.0.0,<3"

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
    CINEQ_SERVICE_NAME=catalog-sync-worker

COPY --from=builder /opt/venv /opt/venv
COPY --chown=10001:10001 tools/seed_visual_embeddings.py tools/export_web_catalog.py tools/daily_taste_picks.py tools/mirofish_persona_loop.py ./tools/
COPY --chown=10001:10001 ott_freshness.py telugu_classifier.py recsys_contract.py ./
COPY --chown=10001:10001 shared ./shared
COPY --chown=10001:10001 data/ott_seen_dates.json ./data/
COPY --chown=10001:10001 web/public/data ./web/public/data

USER 10001:10001

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["sh", "-c", "python tools/daily_taste_picks.py && python tools/mirofish_persona_loop.py --rounds 3 --out /tmp/mirofish_persona_report.json && python tools/seed_visual_embeddings.py --limit 120"]
