# CineQ Master Upgrade Plan (2026-12-29)

Execution plan derived from Phase 1 research ([RESEARCH_SYNTHESIS_2026_12_29.md](../../RESEARCH_SYNTHESIS_2026_12_29.md)) and read-only full-stack audits across RAG/ML, Backend/API/Security/REA, Infrastructure/CI, and Multi-Device/TV UI.

## Objectives

1. Improve recommendation, classifier, search, and similar-title accuracy across every model and every CineQ page with verified Before-vs-After benchmarks.
2. Close all Phase 1 security, REA, redirect-loop, and Neon Postgres RLS/N+1 findings (`SEC-A2` through `SEC-A18`; flag `SEC-A1` keystore rotation for operator execution).
3. Harden Docker, Nginx, Kubernetes (monolith + microservices), Vercel, and GitHub Actions CI/CD with zero broken manifests or CI security blind spots.
4. Deliver Core Web Vitals (`CLS <= 0.1`), dynamic code splitting, WCAG AA contrast/a11y, and a distinct 10-foot GitHub TV Cinema Edition strictly scoped to `.ht-tv-mode`.

---

## Wave 1 Execution Matrix (Strict Disjoint Ownership)

| Wave | Owner | Scope & Primary Deliverables | Key Verification Gates |
| --- | --- | --- | --- |
| **Wave 1.1** | `rag-ml-auditor` | **RAG, Classifiers, RecSys & Similar Engine**: `movie_search.py` lock/year/parallel fixes; `llm_router.py` `SEC-A9` strict `fullmatch` + key rotation + NIM failover + Gemini static-prefix caching; `agentic_rag.py` & `hybrid_rag.py` NFKD/Indic anchor matching + SSCC calibrated fusion + 1-step CRAG retry + `K-RagRec` popularity-selective entity graph; `telugu_classifier.py` L2 LogisticRegression + Platt calibration; `ensemble.py`/`_features.py`/`gbdt_ranker.py`/`recsys_eval.py` cold-start debiasing + `F-ECE@10` + cached `LinUCB`/`MultiActionValueModel`; `similarMovies.ts` typed-array index + collection cap `<=1` + director cap `<=2`; page-level TS recommenders (`tasteEngine.ts`, `surpriseMeEngine.ts`, `smartSearch.ts`, `underratedGems.ts`, `categoryRails.ts`); `seed_catalog.py` & enrichment/export scripts. | `pytest` RAG/RecSys/Similar suites, `python tools/audit_classifier.py`, targeted Vitest suites, Before-vs-After accuracy & latency benchmarks. |
| **Wave 1.2** | `api-sec-auditor` | **Backend Security, API Contracts, Neon `019`, Redirect Loops & Android TV REA**: `neon/migrations/019_rls_indexes_and_audit_definer.sql` (`SEC-A2` RLS + `SECURITY DEFINER` on `ht_archive_user_data()` + hot composite indexes); `rateLimit.ts`/`distributedStore.ts`/`nimServer.ts` (`SEC-A3`/`SEC-A10` IP spoofing + `ephemeralCache` + `redirect: "manual"`); `googleSessionBridge.ts`/`local-account`/`llmRouteGuard.ts`/`nlp/nlg`/`health/cache` (`SEC-A8`/`A11`/`A12`/`A14`/`A18`); `remote/page.tsx` & `neonAuth.ts` (`SEC-A6` Brave/Safari OAuth loop fix); `profileStateService.ts` transactional `UNNEST` batching + FastAPI N+1 elimination, bounded pagination, and `X-Request-Id`/`X-API-Version`/`X-RateLimit-*` parity; `postman/cineq-api.postman_collection.json`, `docs/API_CONTRACT.md`, `docs/SECURITY_AND_REA_AUDIT.md`; Android TV `MainActivity.java` & `AndroidManifest.xml` (`SEC-A16`). | Security/API/redirect `pytest` suites, `python tools/neon_safe_migrate.py --audit`, targeted Vitest suites. |
| **Wave 1.3** | `infra-ci-builder` | **Docker, Nginx, Kubernetes, Vercel & CI/CD**: `.dockerignore` recursive `**/.env*` + artifact excludes (`SEC-A5`); `docker/nginx.conf` & `docker/nginx-microservices.conf` (`X-Vercel-Forwarded-For` strip, `$http_x_forwarded_proto` map + conditional HSTS, scanner/probe blocking, `gzip_comp_level 6` + `gzip_static on`, SSE `/api/nlp/nlg` `proxy_buffering off` + `proxy_cache off`, Vercel `connect-src` CSP); `--forwarded-allow-ips` on all 4 Python HTTP Dockerfiles + `HT_TRUST_PROXY=true` + Compose Redis `--requirepass` non-root UID `10001`; K8s `SEC-A4` secret mounts + `k8s/microservices/secret.example.yaml`, `SEC-A7` Redis auth/PDB/TLS `rediss://` docs + TCP `6379` NetworkPolicy egress, `preStop` hooks, removal of `configuration-snippet`; `vercel.json`/`web/vercel.json` parity + `web/next.config.ts` AVIF/WebP (`unoptimized: isStaticExport`); CI `SEC-A17` PR security + `kubectl kustomize` gates, `weekly-update.yml` `persist-credentials: false`, `pages-smoke.yml` `/share/` + Vercel health/CORS `OPTIONS 204` + no-`307`/`308` checks, `build-apk.yml` dead cleanup removal. | `nginx -t` in `nginxinc/nginx-unprivileged:1.27-alpine`, `docker compose config -q` (both Compose files), `kubectl kustomize k8s` & `kubectl kustomize k8s/microservices`, `pytest tests/test_workflow_sha_pins.py tests/test_docker_k8s_and_model_perf.py tests/test_microservices_docker_k8s.py`. |
| **Wave 1.4** | `ui-tv-auditor` | **Multi-Device UI/UX Pro Max & 10-Foot GitHub TV Cinema Edition**: `next/dynamic` code splitting for 10 modals/views; progressive 24-card (12 on TV) grid pagination; `SimilarPodiumView.tsx` enriched anchor + separated Franchise strip + `aria-busy` skeletons; `loading="lazy" decoding="async"` + explicit dimensions + `w342` mobile posters + `next/font/google` + static-export CSP `<meta>` (`SEC-A15`) + `sw.js` `ht-pwa-shell-v3`; abortable search + WCAG AA contrast + 44px touch targets + modal focus traps/TV Back key handling; 5-pillar `.ht-tv-mode` OLED Cinema + Spotlight Gold (`#F5C518`) TV Edition (Live Focus Preview Stage, 4-stop Cinema Dock, 5% overscan safe margins, TV Similar Theatre + `1-9` Mood Theatre ribbon, Living-Room QR Phone-Pair Card). | `tsc --noEmit` + UI/TV/A11y/design-token Vitest suites. |

---

## Wave 2 Integration & Release Verification Gate (Coordinator-Led After Wave 1)

1. Full repository typecheck (`npm --prefix web run typecheck`), full Vitest suite (`npm --prefix web run test`), and full Python unit/security/RecSys/infra test suites (`pytest`).
2. Dual Next.js build verification:
   - Vercel SSR build (`npm --prefix web run build`)
   - GitHub Pages static export build (`HT_STATIC_EXPORT=1 NEXT_PUBLIC_BASE_PATH=/home-theatre-ai`)
3. Multi-viewport Playwright verification (`390x844` mobile, `1280x800` desktop, `1280x720` `?tv=1` TV Cinema Edition) checking `CLS <= 0.1`, zero console/page errors, zero horizontal overflow, and zero redirect loops.
4. Neon migration `019` dry-run audit (`python tools/neon_safe_migrate.py --audit`) and staged rollout (Neon -> GitHub `main` -> Vercel -> GitHub Pages live smoke).
5. Operator follow-up (`SEC-A1`): rotate Android TV release keystore out-of-band and update `SIGNING_KEYSTORE_B64` / `SIGNING_STORE_PASS` / `SIGNING_KEY_PASS` GitHub Actions secrets per [KEYSTORE_ROTATION_RUNBOOK.md](../../KEYSTORE_ROTATION_RUNBOOK.md).
