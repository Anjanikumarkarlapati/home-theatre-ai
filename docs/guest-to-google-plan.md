# Guest profile to Google profile plan

## Phase 1: audit

The web app stores guest profiles and ratings in browser localStorage. The create-profile password is a local lock, not an account login. Google sign-in uses Neon Auth and currently creates a second empty local profile. The backend has no endpoint that verifies a Google identity and imports a guest profile. A secure same-browser transfer is possible; cross-device account migration isn't part of this change.

## Phase 2: require a guest password

Require a password and confirmation when creating a guest profile. Accept 8 to 128 characters, including spaces and Unicode, with no character-class rule. Continue to hash it before storage. Keep the strength label advisory.

## Phase 3: explicit Google copy

Before Google sign-in, offer the user a selected local profile to copy or an option to keep profiles separate. Persist only the selected local profile ID for the OAuth round trip. On successful Google return, merge ratings by existing timestamps, deduplicate events and lists through the current profile-store merge behavior, and discard the guest password hash from the Google-linked copy. Keep the original guest profile as a recovery copy because no durable server save is available in this build. Explain that this operation remains in the current browser.

## Phase 4: verify and audit

Run TypeScript checks, browser unit tests, targeted profile-gate tests, and live Playwright checks at 390x844 and 1280x800. Review the diff for accidental staging of unrelated user files. Record that browser storage isn't a cross-device identity boundary and that the OAuth handoff needs real-provider testing before release.

## Security checks

- Password confirmation is exact and preserves whitespace.
- Password is never logged, placed in OAuth parameters, or copied to a Google profile.
- Transfer requires an explicit user choice and only targets the selected local profile.
- The incoming Google session is still verified by Neon Auth; a local profile ID alone grants no Google identity.
- Source profile is removed only after the successful OAuth callback.
- Browser-local data remains accessible to scripts running in the same origin; don't describe this as server-side account protection.

## Phase results

- **Phase 1, audit:** complete. The guest profile and its password hash live in browser localStorage. Google OAuth currently authenticates a user through Neon Auth, but no backend endpoint links or imports local guest data.
- **Phase 2, password:** complete. New guest profiles require matching passwords from 8 to 128 characters. All character types remain accepted. New hashes use PBKDF2-SHA256 at 600,000 rounds with a random salt; old hashes retain their encoded round count for verification.
- **Phase 3, copy:** complete for this browser. Google sign-in asks which local profile to copy or whether to keep data separate. The callback merges data into the Google profile, drops the old password hash from that copy, and preserves the source guest as a recovery copy. The dialog states that it doesn't upload or sync the data.
- **Phase 4, checks:** complete locally. TypeScript, Vitest, targeted UI checks, production export, two viewport checks, and package audit results are recorded below.

## Verification record

- `npm run typecheck --workspace=home-theatre-ai-web`: passed.
- `npm test --workspace=home-theatre-ai-web`: 12 files, 68 tests passed.
- `python -m pytest tests/test_profile_gate_ui.py -q`: 3 passed.
- `NODE_ENV=production npm exec --workspace=home-theatre-ai-web -- next build`: static export passed. On Windows the environment assignment was set in PowerShell before running `next build`.
- Live Playwright at 390x844 and 1280x800: profile creation, salted hash format, Unicode password unlock, transfer-choice UI, and no horizontal overflow passed. A real Google OAuth round trip wasn't performed.
- `npm audit --audit-level=high`: 0 vulnerabilities.
- Scrapling HTTP GET of app-generated RRR search links returned 200 for Netflix, JioHotstar, ZEE5, Sun NXT, and SonyLIV. Netflix redirected to its India sign-in page. HTTP 200 confirms reachability only, not title rights or playback.
- Agent-reach reads: ZEE5 showed RRR search results; Netflix showed a sign-in wall; SonyLIV showed cookie consent; JioHotstar returned US bundle copy through the reader; Sun NXT reader returned 403. These reader results aren't used to infer Indian availability.

## Scoped security review

Threats considered: forged Google identity, tampered local profile IDs, accidental source deletion, password disclosure, and local script access. The Google profile ID is derived from the Neon Auth session user; the sessionStorage copy value only selects browser-local data and doesn't grant account access. The source profile is retained because there is no verified durable server write in this flow. Password plaintext is neither persisted nor passed to OAuth; the stored hash is omitted from the Google-linked copy. The `npm audit` dependency check found no known package vulnerabilities at high severity.

Residual risk: localStorage data and password hashes are readable by same-origin JavaScript and can be modified by the device owner. This is a local profile lock, not server authentication. This change doesn't provide cross-device transfer, server-side ownership, or an audit trail. Don't present it as a cloud account migration until a backend Google-token verification and household import endpoint exist.
