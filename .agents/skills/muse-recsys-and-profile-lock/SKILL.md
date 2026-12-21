---
name: muse-recsys-and-profile-lock
description: Use when building, testing, or modifying profile password locks, the Who's Watching entry gate, or the Muse serendipity recommendation engine in Home Theatre AI.
---

# Muse Serendipity Agent & Profile Password Lock

**Core principles:**
1. **Hash every password, never store plaintext.** Use salted PBKDF2-SHA256 (`100_000` iterations, 16-byte random salt) and constant-time comparison. Allow any user password length `1..128` without artificial complexity bans.
2. **Gate entry honestly.** Show **Who's watching?** on fresh sessions (`sessionStorage`). Document clearly that a static client-side lock is a household privacy lock while FastAPI + Neon Postgres enforces server-side auth.
3. **Break echo chambers with Muse.** Always balance exploitation (proven favorites) with cross-genre/cross-language latent bridges and low-exposure Bayesian-quality novelty bonuses, while keeping `year >= 2000`, `is_released`, zero hallucinated IDs, and zero disliked-item leakage.

## Key Files & Contracts
- **Backend passwords**: `backend/auth_passwords.py` (`hash_password`, `verify_password`), `backend/routers/profiles.py` (`PUT /{id}/password`, `POST /{id}/verify-password`). Never include `password_hash` in response schemas.
- **Muse agent**: `recsys_models/muse_agent.py` (`compute_muse_discoveries`), wired into `PersonalRecSysPipeline.recommend()` as `muse_discoveries`.
- **UIs**: `frontend/src/App.jsx` (React) and `generate_feed.py` (`index.html`). Both render **Who's watching?** first, support **Lock / Switch Profile**, allow changing/setting any password, and display **Muse Discoveries** with plain-language bridge explanations.

## Common Mistakes (Avoid)
- Hardcoding plaintext passwords in JS, SQL, tests, or Git commits.
- Returning `password_hash` in `GET /api/v1/profiles` or overview payloads.
- Recommending already-rated, watched, or disliked items inside `muse_discoveries`.
- Adding `backdrop-filter: blur` on the profile gate overlay (slows Smart TV WebViews).

## Verification Checklist
- [ ] `pytest tests/test_profile_passwords.py tests/test_muse_agent.py tests/test_fastapi_backend.py -q` passes.
- [ ] Secret scan shows zero plaintext default password occurrences in tracked files.
- [ ] Playwright confirms fresh session opens **Who's watching?**, wrong password rejects, right password unlocks, and **Lock / Switch** re-locks.
