# syntax=docker/dockerfile:1.7
# Multi-stage hardened Next.js standalone image for CineQ / Home Theatre AI
# Build from repository root:
#   docker build -f web/Dockerfile -t cineq-web:latest .

FROM node:22-alpine AS deps
WORKDIR /app/web
RUN apk add --no-cache libc6-compat
COPY web/package.json web/package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi

FROM node:22-alpine AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 \
    NEXT_OUTPUT_STANDALONE=1 \
    NODE_ENV=production
COPY --from=deps /app/web/node_modules ./web/node_modules
COPY shared ./shared
COPY web ./web
WORKDIR /app/web
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
RUN apk add --no-cache dumb-init && \
    addgroup --system --gid 10001 nodejs && \
    adduser --system --uid 10001 --ingroup nodejs nextjs

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000

COPY --from=builder --chown=10001:10001 /app/web/.next/standalone ./
COPY --from=builder --chown=10001:10001 /app/web/.next/static ./web/.next/static
COPY --from=builder --chown=10001:10001 /app/web/public ./web/public

USER 10001:10001
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "web/server.js"]
