---
name: nextjs-tv-migration
description: Use when migrating Home Theatre AI HTML/CSS/JS screens into the Next.js App Router + React 19 + Tailwind CSS v4 static export (`web/`) or updating its GitHub Pages / Android TV CI/CD pipeline.
---

# Next.js + Tailwind TV Migration Rules

**Core principle:** Convert inline HTML/CSS/JS incrementally into typed React components with **zero loss** of Smart TV D-pad ergonomics, GitHub Pages zero-server hosting, or security invariants.

Plan reference: [docs/superpowers/plans/2026-12-21-nextjs-tailwind-migration-plan.md](../../../docs/superpowers/plans/2026-12-21-nextjs-tailwind-migration-plan.md).

## Non-Negotiable Architecture Rules
1. **Static export for Pages + APK**: Always keep `output: "export"`, `trailingSlash: true`, and `images: { unoptimized: true }` in `web/next.config.ts`. Never introduce SSR-only APIs inside `web/app/` (server logic stays in FastAPI `backend/`).
2. **Prefix public assets with `basePath`**: Under GitHub Pages (`/home-theatre-ai/`), load JSON/SVG/assets using `NEXT_PUBLIC_BASE_PATH` and test `web/out/` mounted under `/home-theatre-ai/`.
3. **Preserve TV WebView hooks**: Keep `HTAndroidBridge` calls (`launchOtt`, `startVoiceSearch`, `hasVoiceSearch`, `htOnVoiceResult`, `htRestoreFocus`), keycodes `13/23/66/160`, `1–9` shortcuts, 3-tier Smart Back, and `calibrateTvZoom` inside `web/lib/tvBridge.ts`.
4. **Zero blurs & exact tokens**: Map `Matinee Charcoal & Vermilion` tokens into Tailwind `@theme` in `web/app/globals.css`. Zero `backdrop-filter: blur`, zero `padding: 5%` on TV, zero `dangerouslySetInnerHTML`.
5. **Security & passwords**: Never store plaintext passwords in source or bundles; reuse `web/lib/passwordHash.ts` (salted PBKDF2-SHA256) and `credentials: "omit"` CORS fetch calls.

## Cutover Checklist
- [ ] Split JSON catalog exported cleanly (`year >= 2000`, `is_released == true`, zero duplicate IDs).
- [ ] `web/` passes `typecheck`, `lint`, `test`, and `npm run build` with `NEXT_PUBLIC_BASE_PATH=/home-theatre-ai`.
- [ ] Playwright verifies `web/out/` under `/home-theatre-ai/` at `1280×720` (TV), `2560×1080`, `1440×900`, `1024×768`, `768×1024`, `390×844`, and `/remote/`.
- [ ] Live Pages smoke workflow passes before deleting legacy `frontend/` or HTML template renderer.
