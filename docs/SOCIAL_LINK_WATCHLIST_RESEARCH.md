# Social Media Link to Watchlist Resolution Research

> Grounded against `Anjanikumarkarlapati/home-theatre-ai` (`c978b42`) and sources ingested into the **Research** NotebookLM workspace (`notebooks/c378d730-701a-4956-9f96-d109304d1b64`).

## 1. Executive Summary

Home Theatre AI already ships a strong SSRF-hardened server resolver in `web/lib/server/sharedLinkResolver.ts` (`1,082` lines) supporting YouTube and X oEmbed, Open Graph parsing, Gemini vision fallback on thumbnails/screenshots, strict host allowlists, manual redirect hop checks, byte caps (`300 KB` HTML/JSON, `4 MB` images), and graceful degradation when `GEMINI_API_KEY` is absent.

Two major 2026 platform shifts unlock **much higher accuracy** across Instagram, Threads, Facebook, X, YouTube, and TikTok without violating Terms of Service or using credentialed scraping:

1. **Meta reinstated tokenless oEmbed endpoints** for public single posts on **Instagram**, **Facebook**, and **Threads**. Adding these exact hosts to `ALLOWED_OEMBED_HOSTS` eliminates a huge share of Instagram login-wall blind spots.
2. **TikTok also exposes an open, tokenless oEmbed endpoint** (`https://www.tiktok.com/oembed?url=...`), expanding coverage beyond YouTube and X.

---

## 2. Platform Metadata & oEmbed Landscape (2026)

| Platform | Official Tokenless oEmbed Endpoint | Auth Needed? | Login Wall Risk (Direct HTML) | Notes & Limits |
| --- | --- | --- | --- | --- |
| **Instagram** (Post / Reel) | `https://graph.facebook.com/v25.0/instagram_oembed?url={URL}` | **No** (public single posts) | High | Reinstated in 2026 for single public posts; no bulk/timeline/stories/private posts. |
| **Threads** | `https://graph.threads.net/oembed?url={URL}` | **No** (public single posts) | Medium | Returns embed HTML & basic metadata; Graph API publishing/search still requires App Review. |
| **Facebook** (Post / Video) | `https://graph.facebook.com/v25.0/oembed_post?url={URL}` / `oembed_video?url={URL}` | **No** (public single posts) | High | Same public single-post scope as Instagram. |
| **YouTube** (Video / Shorts) | `https://www.youtube.com/oembed?url={URL}&format=json` | **No** | Low | Returns reliable `title`, `author_name`, and `thumbnail_url`. |
| **X (Twitter)** | `https://publish.twitter.com/oembed?url={URL}` | **No** | **Very High** | Returns minimal HTML/author text; no high-res media arrays or thread replies. Deep metadata requires paid X API v2. |
| **TikTok** | `https://www.tiktok.com/oembed?url={URL}` | **No** | High | Returns title/caption, author, and thumbnail for public videos. |
| **Reddit** | Public JSON / Open Graph only (no official tokenless oEmbed) | Often rate-limited | Medium | Rely on user-shared text, OG tags, or screenshot fallback; avoid scraping. |

> **Policy & Compliance Invariant**: Never store or replay user session cookies (`credentials: "omit"`), never bypass login walls or CAPTCHAs, and never attempt bulk scraping. When a post is private, deleted, or behind a hard login wall, fall back gracefully to user-supplied screenshot OCR/VLM or the **Pending Shares Inbox** (`public.profile_pending_shares`).

---

## 3. Recommended Multi-Signal Resolution Pipeline

```mermaid
flowchart TD
    A["Incoming Share (URL / text / screenshot)"] --> B["Validate & Canonicalize URL\n(HTTPS allowlist, strip tracking params)"]
    B --> C{"Shortcode Cache Hit?"}
    C -->|Yes| G["Entity Match vs Catalog + TMDB"]
    C -->|No| D["Parallel Public Signal Fetch\n(Tokenless oEmbed + OG Tags, zero cookies)"]
    D --> E{"Strong Title Signal?"}
    E -->|Yes| G
    E -->|No| F["Thumbnail or Uploaded Screenshot\n-> Gemini Multimodal Extraction"]
    F --> G
    G --> H{"Confidence Score"}
    H -->|High >= 0.85| I["Auto-Suggest One-Tap Add to Watchlist\n(or Pending Queue if batch)"]
    H -->|Medium 0.50 - 0.84| J["Confirm Card (Top 3 Candidates)"]
    H -->|Low / No Signal| K["Save to profile_pending_shares Inbox"]
```

### Signal Fusion Rules
1. **Normalize shared payloads first**: Android share sheets frequently put the URL inside `text` instead of `url` (already handled by `web/app/share/page.tsx`). Strip tracking query params (`igsh`, `s`, `t`, `si`, `utm_*`) before computing the cache key so identical reels hit the same cache entry.
2. **Parallel oEmbed + Open Graph**: Race tokenless oEmbed against direct OG tag extraction with strict timeouts (`<= 4.5s`), byte caps (`300 KB`), and manual redirect hop re-validation against the HTTPS host allowlist.
3. **Multimodal Vision Fallback (Gemini)**: Only invoke when text signals are generic (e.g., `"Login • Instagram"`, `"X"`). Request strict JSON schema output (`title`, `year`, `language`, `mediaType`, `confidence`, `evidenceText`) and never cache raw image bytes.
4. **Canonical Entity Resolution**: Match extracted candidates against the local catalog first (fast, zero external quota), then TMDB search with exact/fuzzy title + year + original language boosting. Disambiguate Telugu/Tamil/Malayalam/Hindi dubs and remakes by year and cast hints.
5. **Deduplication & Idempotency**: Key watchlist additions on `(profile_id, tmdb_id)` and pending shares on `(profile_id, canonical_url)` (matching `neon/migrations/007_google_central_vs_local_guest.sql`).

---

## 4. Security & Privacy Hardening Checklist

- **SSRF Protection**: Exact HTTPS host allowlists for page targets, oEmbed endpoints, and CDN thumbnail hosts. Reject IP literals (`10.x`, `127.x`, `169.254.x`, `192.168.x`, IPv6), non-`443` ports, credentials in URLs, and validate **every** redirect hop manually.
- **Rate Limiting & Cost Caps**: Enforce per-IP/profile rate limits on `/api/resolve-shared-link`, especially before invoking Gemini vision. Return graceful `tier: "pending"` instead of HTTP `500` when `GEMINI_API_KEY` is missing or rate-limited.
- **Prompt Injection Defense**: Treat all fetched captions, OG descriptions, oEmbed HTML, and OCR text strictly as untrusted data. Never render raw oEmbed `html` unsanitized in the DOM (avoid XSS).
- **Minimal Retention**: Cache only resolved metadata (`title`, `year`, `tmdbId`, `source`, `confidence`) — never store user-uploaded screenshots or signed CDN thumbnail URLs long-term.

---

## 5. Specific Code Deltas for `home-theatre-ai`

| File | Current State (`c978b42`) | Recommended Upgrade |
| --- | --- | --- |
| `web/lib/server/sharedLinkResolver.ts` | `ALLOWED_OEMBED_HOSTS` only contains `www.youtube.com` and `publish.twitter.com`. | Add `graph.facebook.com`, `graph.threads.net`, and `www.tiktok.com` to `ALLOWED_OEMBED_HOSTS` and implement URL builders for Instagram, Threads, Facebook, and TikTok tokenless oEmbed. |
| `web/lib/shareMatcher.ts` | Classifies Instagram, X, and YouTube hosts. | Extend `ALLOWED_SHARE_HOSTS` and `classifySourcePlatform` to include `threads.net` / `www.threads.net`, `threads.com`, `tiktok.com` / `vm.tiktok.com`, and strip tracking params (`igsh`, `si`, `utm_*`) in canonicalization. |
| `web/app/manifest.ts` + `web/public/sw.js` | `GET` text/url `share_target` only. | Support `POST` `multipart/form-data` image sharing (`image/jpeg`, `image/png`, `image/webp`) in `sw.js` → `/share/` so Android screenshot shares open directly into Gemini resolution. |
| **iOS Share Flow** | No OS share-sheet receiver on Safari PWA. | Ship an **Apple Shortcuts** action ("Send to Home Theatre AI") calling `https://<host>/share/?url=...` immediately; follow with a **Capacitor v8+ Swift Share Extension** using App Groups. |
| **Neon Persistence** (`007_google_central_vs_local_guest.sql`) | `profile_pending_shares` already enforces `UNIQUE (profile_id, url)`. | Store canonicalized (tracking-param-stripped) URLs before insert so duplicate shares from different apps collapse cleanly. |

---

## 6. Primary Sources & References

- [Meta Developers — Instagram oEmbed Documentation](https://developers.facebook.com/docs/instagram-platform/oembed/)
- [Meta Threads oEmbed Endpoint Overview (SpotlightWP 2026 summary)](https://spotlightwp.com/)
- [YouTube oEmbed Endpoint Reference](https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=dQw4w9WgXcQ&format=json)
- [X (Twitter) oEmbed Documentation (`publish.twitter.com`)](https://developer.x.com/en/docs/x-for-websites/embedded-tweets/overview)
- [TikTok oEmbed Endpoint Reference](https://www.tiktok.com/oembed)
- [MDN Web Docs — `share_target` Manifest Member](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/share_target)
- [Apple Developer — Share Extensions](https://developer.apple.com/library/archive/documentation/General/Conceptual/ExtensibilityPG/Share.html)
