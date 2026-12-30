# syntax=docker/dockerfile:1.7
# Dedicated hardened microservice image: CineQ Auth, Profile & Events Service
# Zero ML/NumPy bloat, minimal attack surface, non-root UID 10001, read-only rootfs ready.
# Build from repository root:
#   docker build -f services/auth-profile/Dockerfile -t cineq-auth-profile:v1.0.0 .

FROM python:3.12-slim AS builder
WORKDIR /build

ENV PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

COPY requirements-backend.txt ./
RUN pip install --upgrade pip && \
    pip install -r requirements-backend.txt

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
    CINEQ_SERVICE_NAME=auth-profile-service \
    UVICORN_WORKERS=2 \
    PORT=8001

COPY --from=builder /opt/venv /opt/venv
COPY --chown=10001:10001 backend ./backend
COPY --chown=10001:10001 shared ./shared
COPY --chown=10001:10001 recsys_contract.py ./

USER 10001:10001
EXPOSE 8001

HEALTHCHECK --interval=20s --timeout=4s --start-period=15s --retries=3 \
  CMD python -c "import urllib.request,sys; r=urllib.request.urlopen('http://127.0.0.1:8001/healthz',timeout=3); sys.exit(0 if r.status==200 else 1)"

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["sh", "-c", "exec uvicorn backend.microservices:get_auth_profile_app --factory --host 0.0.0.0 --port ${PORT:-8001} --workers ${UVICORN_WORKERS:-2} --limit-concurrency 128 --timeout-keep-alive 15 --proxy-headers --forwarded-allow-ips=\"${HT_FORWARDED_ALLOW_IPS:-127.0.0.1,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16}\" --no-server-header"]
