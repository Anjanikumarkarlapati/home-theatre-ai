# Cross-Platform Social Reel Detection & Scale Research

**Date:** 2026-12-25  
**Scope:** Reliable Reel & short-form video movie detection across **7 platforms** (Instagram, Threads, Facebook, X/Twitter, YouTube Shorts, TikTok, Reddit), library selection, serverless scale architecture, and Neon L2 caching.  
**Research Channels Used:**
- **Agent Reach (`web` channel, Exa backend):** Queried 2025–2026 social metadata extraction libraries and architectures (`open-graph-scraper` v6.14.2, `open-graph-scraper-lite`, `htmlparser2` v12, `metascraper`, `unfurl.js`, `wuaishare/sharextract` v0.23, `dealnews/metadata`, `openlink`, Apify link-preview extractor architecture).
- **Web Search Grounding:** Platform-by-platform oEmbed, OpenGraph, JSON-LD, anti-bot, and link-preview UA reliability matrix.
- **NotebookLM (`gemini-notebook` MCP):** Calling `list_notebooks` returned **`Unauthorized`** in this session (OAuth `ya29.` ~1h token expired); refresh the token before live NotebookLM queries.
- **Gemini Deep Research (`/gemini-deep-research`):** Paid third-party background job (`$2–$5`/run, `2–10 min`) gated behind explicit user approval per `SKILL.md` Safety Gate — not launched autonomously without cost approval.

---

## 1. Library Evaluation (Node.js / TypeScript 2026)

| Library | Version / License | OpenGraph | Twitter Cards | JSON-LD | Pre-fetched HTML | Verdict for Home Theatre AI |
| --- | --- | :---: | :---: | :---: | :---: | --- |
| **`htmlparser2`** | `12.x` / MIT | Yes (streaming SAX) | Yes (streaming SAX) | Merged w/ JSON-LD parser | **Yes** (HTML input) | **SELECTED.** Replaced `open-graph-scraper-lite@3.0.0` after `npm audit --omit=dev --audit-level=high` flagged 10 GHSA DoS advisories (9 high, 1 moderate) in `cheerio@1.2.0` (`domutils`, `parse5`, `css-what`, `css-select`). Streaming SAX runs in $O(n)$ time / $O(1)$ stack depth with **0 vulnerabilities** and preserves our SSRF-hardened fetcher (`fetchWithSafeRedirects`). |
| `open-graph-scraper-lite` | `3.0.0` / MIT | Yes | Yes | Yes | Yes | Rejected during CI security gate: bundles `cheerio@1.2.0` with 10 unpatched high/moderate DoS advisories on untrusted HTML. |
| `open-graph-scraper` | `6.14.2` / MIT | Yes | Yes | Yes | Yes | Same `cheerio@1.2.0` advisories plus bundles `undici` network fetcher. |
| `metascraper` | MIT | Yes | Yes | Yes | Yes | Strong rule-based chain, higher plugin count/dependency tree; overkill when combined with our domain-specific Reel/movie matcher. |
| `unfurl.js` | MIT | Yes | Yes | Yes | No (URL only) | Cannot accept pre-fetched HTML — bypasses our per-hop DNS/IPv4/IPv6 SSRF guard. Rejected. |

---

## 2. Platform-by-Platform Reel & Short-Form Reliability Matrix

| Platform | Short-Form / Share URL Patterns | Official oEmbed | OG / Twitter / JSON-LD | Hydration / Special Signals | Primary Failure Modes |
| --- | --- | --- | --- | --- | --- |
| **YouTube & Shorts** | `youtube.com/shorts/{id}`, `youtu.be/{id}`, `music.youtube.com`, `youtube-nocookie.com` | **High** (`www.youtube.com/oembed`, returns `title`, `author_name`, **`thumbnail_url`**) | **High** (`VideoObject` JSON-LD) | `oembed.thumbnail_url` fallback | Very low risk; official oEmbed works tokenless. |
| **TikTok** | `tiktok.com/@u/video/{id}`, `vm.tiktok.com/{code}`, `vt.tiktok.com/{code}`, `tiktok.com/t/{code}` | **Moderate-High** (`www.tiktok.com/oembed`, returns `title`, `author_name`, **`thumbnail_url`**) | Low-Moderate (shell HTML) | `__UNIVERSAL_DATA_FOR_REHYDRATION__` / `SIGI_STATE` JSON (`desc`, `cover`) | Short-link redirects, Cloudflare/WAF shells. |
| **Instagram Reels** | `instagram.com/reel/{code}`, `/reels/`, `/share/reel/`, `/p/`, `/tv/`, `instagr.am` | Token or opt-in tokenless (`META_OEMBED_TOKEN` / `META_OEMBED_TOKENLESS=1`) | Moderate with link-preview UA (`WhatsApp/2.23.20.0`) | `og:image` -> Gemini Vision | Datacenter IP login walls; generic `"Login • Instagram"` shells. |
| **Facebook Reels** | `facebook.com/reel/{id}`, `/reels/`, `/share/r/`, `/share/v/`, `/watch`, `fb.watch/{code}`, `fb.com` | Token or opt-in tokenless (`oembed_post`) | Moderate with link-preview UA | `og:title`/`og:description`/`og:image` | Redirect chains + generic login wrappers. |
| **Threads** | `threads.net/@u/post/{code}`, `threads.com/@u/post/{code}` | Public (`graph.threads.net/oembed`) | Moderate (`og:description` holds post text) | `og:image` may be avatar; prefer text signals first | Dynamic client rendering; profile-avatar `og:image`. |
| **X / Twitter** | `x.com/.../status/{id}`, `twitter.com/.../status/{id}`, `mobile.twitter.com` | **High** (`publish.twitter.com/oembed`, `omit_script=true`) | Low-Moderate (login wall HTML) | `oembed.html` blockquote `<p>` text | Paid API v2 for deep media; oEmbed has text/author only. |
| **Reddit** | `reddit.com/r/.../comments/{id}`, `old.reddit.com`, `m.reddit.com`, `redd.it/{id}` | Public (`www.reddit.com/oembed`, returns `title`, `author_name`, `thumbnail_url`) | Moderate (`og:title`/`og:description`) | `i.redd.it` / `preview.redd.it` / `external-preview.redd.it` | Rate limiting on datacenter IPs. |

---

## 3. Six-Tier Extraction Ladder (Production Architecture)

Following the extraction hierarchy validated across `sharextract` v0.23 and `dealnews/metadata`:

1. **Tier 0 — Canonicalize & Cache Lookup (L1 Memory -> L2 Neon `public.shared_link_cache`):**
   - Strip tracking params (`igsh`, `igshid`, `si`, `s`, `t`, `fbclid`, `tt_from`, `ref*`, `utm_*`).
   - Compute deterministic canonical key (`ig:`, `fb:`, `tt:`, `yt:`, `x:`, `threads:`, `rd:`).
   - Check L1 in-process `Map` (30 min TTL, hot path `<1 ms`), then L2 Neon `public.shared_link_cache` (24 hr TTL, shared across all Vercel serverless instances — prevents redundant upstream fetches and protects Gemini Vision quota). **Zero raw image bytes, zero CDN signed URLs, zero PII stored.**
2. **Tier 1 — Parallel Public oEmbed + SSRF-Hardened HTML Fetch (`fetchWithSafeRedirects`):**
   - Per-hop DNS resolution (`dns.promises.lookup({ all: true, verbatim: true })`) blocking loopback, RFC1918, CGNAT, link-local/metadata (`169.254.0.0/16`), IPv4-mapped IPv6, NAT64, 6to4, ULA, multicast.
   - `credentials: "omit"`, strict HTTPS-only allowlists, `300 KB` HTML/JSON cap, `4 MB` image cap, `4.5s` timeout.
   - Preserve `oembed.thumbnailUrl` (validated against `isAllowedThumbnailUrl`) for Vision fallback.
3. **Tier 2 — 2-Pass Link-Preview User-Agent Retry (Zero Cookies, Zero Login Bypass):**
   - When Pass 1 returns empty/boilerplate HTML for Meta/TikTok/X hosts, retry once with a standard link-preview User-Agent (`WhatsApp/2.23.20.0`) so platforms return their public link-preview OG tags cleanly.
4. **Tier 3 — Structured Metadata Parsing (`htmlparser2` v12 streaming SAX + JSON-LD + Hydration + oEmbed Discovery):**
   - Parse OpenGraph (`og:*`), Twitter Cards (`twitter:*`), JSON-LD (`VideoObject`, `SocialMediaPosting`, `Movie`), TikTok public hydration JSON (`__UNIVERSAL_DATA_FOR_REHYDRATION__` / `SIGI_STATE`), and `<link rel="alternate" type="application/json+oembed">` discovery (strictly gated by `ALLOWED_OEMBED_HOSTS`).
5. **Tier 4 — Gemini Multimodal Vision Fallback (Dual-Key `GEMINI_API_KEY_2` -> `GEMINI_API_KEY_1`):**
   - Triggered when text signals are missing **or weak/generic short-form filler** (e.g., hashtags/emojis only or `< 6` meaningful alpha chars).
   - Uses `og.image || jsonLd.thumbnailUrl || oembed.thumbnailUrl` (validated against `ALLOWED_THUMBNAIL_*` allowlists) with strict JSON schema output.
6. **Tier 5 — Graceful Degradation (`tier: "pending"` -> Pending Share Inbox + Screenshot Upload):**
   - Private posts, hard login walls, CAPTCHAs, or missing `GEMINI_API_KEY` never HTTP 500 or bypass platform controls; they route cleanly to `profile_pending_shares` with screenshot upload or manual movie clue matching.

---

## 4. Scaling Notes (Serverless Reliability)
- **Why L2 Neon Cache Matters:** Vercel serverless functions cold-start and fan out across instances, making in-memory `Map` caches miss frequently. Storing resolved metadata in `public.shared_link_cache` (keyed by `canonical_key`, indexed on `expires_at`) converts repeated viral Reel shares across users into a single `<15 ms` indexed lookup while cutting upstream anti-bot blocks and Gemini Vision spend.
- **No Unbounded Headless Browsers on Vercel:** Headless Chromium / stealth proxy scraping breaks Vercel function budgets/cold starts and violates ToS / anti-bot gates. Our zero-cookie 6-tier ladder + Gemini Vision + user screenshot fallback keeps P95 latency low, costs predictable, and security boundaries strict.
- **Optional Future Enhancement:** If approved later, a paid `/gemini-deep-research` run or a dedicated external metadata microservice (e.g., self-hosted Playwright worker outside serverless) can benchmark real-world recall per platform on a curated public test corpus.
