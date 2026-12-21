# Deprecated: `frontend/` Vite Client

> **Status:** Deprecated under the Strangler-Fig migration plan. Do **not** add new features here.

The canonical, production frontend for Home Theatre AI is now **`web/`** (Next.js + Tailwind CSS static export with offline-first sync, RFC 8725 JWT auth client, dwell/impression telemetry, canonical dubbed-title deduplication, and 6-surface personalized rails).

## Migration Path
- Use **`web/`** for all UI, TV D-pad, mobile, and Phone Remote changes.
- Run the canonical frontend locally from the repo root with `npm run dev` (serves `web/` on port `3000`).
- Legacy `frontend/` files remain in-tree temporarily for historical reference and will be removed after two release cycles with zero traffic.
