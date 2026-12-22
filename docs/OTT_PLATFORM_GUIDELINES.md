# OTT Platform Research and Frontend Guidelines

**Research snapshot: 22 December 2026.** This is a product and UX synthesis from public provider help, terms, and product pages. It is not an audit of private apps, binaries, accounts, or service APIs. Device support, playback quality, rights, branding, and app availability change; recheck provider pages before a release. The matrix below describes public availability signals, not a guarantee that every title, feature, plan, or device combination works.

Related product manual: [DESIGN_THESIS.md](DESIGN_THESIS.md). The app’s design system and household product needs take precedence over any provider’s branded UI.

## 1. Research summary

The useful shared pattern across providers is a fast route from discovery to a title, a clear device-appropriate viewing action, and predictable playback/profile controls. The differences that matter to Home Theatre AI are service availability by device, region and plan; live versus on-demand catalog; regional-language depth; ad/free/subscription/rental entitlements; and whether a TV session is activated from another device.

Do not reproduce any provider’s interface, logos, colors, artwork, wording, or proprietary iconography as the app’s design. Treat each service as a destination and catalog source. Use the project’s own warm charcoal design system, normalized platform names, licensed artwork, accessible text, and a consistent action vocabulary.

## 2. Provider and device evidence

| Service | Publicly documented footprint / behavior | Product implication |
| --- | --- | --- |
| Netflix | Official support lists smart TVs, streaming devices, phones, tablets and computers. Audio/subtitle selection is available on supported titles; TV users reach playback options with remote arrows. | Preserve title-level audio/subtitle availability as metadata when known. TV detail and playback controls need explicit D-pad focus and short labels. |
| Prime Video | Official help documents Android, iOS, Windows, smart-TV and connected-device variants; feature support varies by model. Profiles, subtitles and audio description are supported on documented device classes, with catalog differences. | Keep device claims conservative and represent access type (free, subscription, rent/buy, add-on) separately from platform availability. |
| Amazon MX Player | Amazon announced phased unification into Prime Video. The official MX help page says Android remains, while iOS, MX TV and desktop/mobile websites are to be discontinued; Prime Video receives the combined destination. | Normalize MX Player as legacy/transition metadata, not a stable independent TV/web destination. Prefer Prime Video for new deep links; keep MX name aliases for older catalog records and verify before launch. |
| JioHotstar | Current India terms list desktop browsers, Android/iOS/iPadOS, Android TV, Apple TV, LG, Fire TV, Samsung and Chromecast. Terms say mobile-browser streaming is unavailable and mobile/web playback does not support 4K; supported device list can change. | Direct users on phones to the native web app experience if needed; do not promise 4K outside supported living-room setups. Filter availability independently from quality. |
| ZEE5 | Current help lists desktop browsers, Android/iOS, Android/Google TV, Samsung, LG, Apple TV, Fire TV and Chromecast; the page says tablets are not currently supported and identifies unsupported legacy Sony CEB TVs. | Detect/describe unsupported device cases honestly. Do not assume “Android phone support” implies tablet or all Sony TV support. |
| SonyLIV | Official help lists mobile/tablet and web support plus Android TV, Apple TV, selected Samsung/LG/Sony/VIDAA-class TVs and Fire TV; some account flows activate a TV using a code from phone/web. Subscription entitlements differ by plan. | Model TV activation as a cross-device flow. Avoid implying all plans support all platforms or quality tiers. |
| aha | Its public about page lists iOS, Android, web, smart TVs, Apple TV, Fire TV and Roku; terms say device compatibility may change. | Prioritize Telugu/Tamil language discovery and treat supported-device status as time-sensitive. |
| Sun NXT | Official Google Play product page describes Android, iOS, tablet and connected-TV use, regional languages, live TV, subtitles, downloads and continuation across supported devices. | Make language, live channel, and serial/movie formats first-class catalogue facets. Treat TV support as “supported connected TV” rather than a promise for every model. |
| Hoichoi | Official about page lists mobile, tablet, laptop/web and smart TV, including Android TV, Fire TV, Roku, Apple TV, LG, Samsung and Mi TV; it documents Bengali/English language options, downloads and parental PIN. | Regional-language labels, subtitles and household controls are core discovery metadata, not secondary decorations. |
| Apple TV | Apple Support documents the Apple TV app across selected smart TVs and streaming devices, including Android/Google TV; some platforms can play subscriptions/purchases but cannot purchase in-app. | Separate “can watch” from “can purchase here”; a platform destination can have capability limits without blocking playback. |
| Lionsgate Play | Present in the project’s OTT registry and catalog, but current device support should be verified against its live official support page before device-specific claims. | Keep service-level deep-link confidence separate from verified device compatibility. |
| MUBI | Present in the project registry. Confirm territory-specific TV, mobile and browser support with current MUBI help before making claims. | Preserve region and platform provenance; do not infer India catalog availability from global service presence. |
| Vi Movies & TV | Present in the project registry. Current device support and catalog paths require current Vi/provider verification. | Mark as provider-specific and region-sensitive. Show only when backed by recent source data. |
| ETV Win | Present in the project registry. Recheck official current TV, browser and device requirements before asserting platform support. | Telugu catalog and language navigation are valuable; do not infer all Smart TV models are covered. |
| YouTube | Supported as a destination on common browser/mobile/TV clients, but title availability can be official, rental, paid or user-uploaded. | Treat YouTube as a destination with explicit content/offer type; distinguish official playable items from trailers and search-only fallback. |

This is the currently researched major set, not a claim that it enumerates every OTT service in every territory. Keep the registry extensible and surface only providers with normalized identity and evidence.

## 3. Cross-service information model

Represent a title’s availability as a set of offers, not a single string:

```ts
type AvailabilityOffer = {
  providerKey: string;
  region: string;
  access: "included" | "free_with_ads" | "subscription_add_on" | "rent" | "buy" | "live" | "unknown";
  offerUrl?: string;
  deviceTargets?: Array<"web" | "android" | "ios" | "tv" | "tablet">;
  verifiedAt?: string;
  source?: string;
  confidence: "verified" | "catalog_reported" | "search_fallback" | "unknown";
};
```

Design implications:

- Say **“Available on Prime Video”** only when a current offer record supports it. Where access tier is uncertain, say **“Check Prime Video”** and use a search fallback.
- Show “included”, “free with ads”, “rent”, “buy”, and “add-on” distinctly where verified. Never infer subscription inclusion from a provider match.
- Use an “availability checked” timestamp in data or internal QA, not as noisy card chrome. Expired or stale records fall back to a provider search, not a false direct-play claim.
- Keep territory in the model. “Available in India” is a meaningful claim and cannot be inferred from global listing.
- A direct launch link must be separate from provider icon/name. If unsupported, open a safe HTTPS provider search page. Never synthesize unvalidated custom schemes from untrusted content.
- Store content rating source and certification region. Kids mode hides unknown certification values; genre tags and an internal “family safe” heuristic are not certification data.
- Capture language dimensions separately: original language, available audio languages, subtitle languages, and dubbed status. Unknown remains unknown.
- Keep provider brands as labels/logos only where permitted. Provide accessible text labels and do not rely on brand color to communicate availability.

## 4. Product surface guidelines

### Home

Order the home surface: featured title, Continue Watching, For You, then broad editorial/discovery rails. Keep each rail’s recommendation explanation to one short sentence. Use one clear availability line and a single primary action. Never let provider marks collide with title, certification or rating labels.

### Search and filters

- Search has one canonical location per device. Preserve instant local matches while typing; explicit Enter/Ask triggers conversational NLU. Voice is inside search; no floating mic over content.
- Use normalized filters: language, genre/mood, runtime, year, provider, access type, and family rating. Use one horizontal row on laptop/TV; a single bottom sheet on phone; compact sheet/drawer on tablet.
- Provider selection should be a searchable labelled list or compact multi-select, not a wall of logos or clustered pills. Use text labels on TV and screen readers.
- State active filters in plain language and provide one “Clear filters” action. Result count and empty state name the next step.
- Similar-title/actor/director queries should preserve the user’s words while exposing the parsed interpretation for correction.

### Title details

Show title, year, duration, original language, certification, synopsis, availability/access type and data confidence in a stable hierarchy. Make “Watch on …” the primary action only when a verified offer exists; otherwise use “Search …”. Keep rating/list actions secondary. The TV detail view is full-screen, phone uses a bottom sheet, and laptop/tablet use a centred dialog or responsive detail pane.

### Household/profile surfaces

Keep viewing profiles distinct from Google sign-in members. Explain which profile is active and offer a clear switch. Kids/private profile PIN is a screen lock, not account authentication. Profile deletion and household actions require explicit confirmation. Avoid displaying personal account email in shared-TV chrome.

### Playback handoff and phone remote

The catalogue app is a discovery and handoff surface; it does not impersonate provider playback. Show destination and offer type before handoff. For a phone remote, pair with an authenticated household TV, show the selected TV name, and report delivery only after TV acknowledgement. If offline, preserve the query locally and show that it was not delivered.

## 5. Device-specific interaction rules

### TV (Android TV, Google TV, Fire TV WebView, smart-TV browser)

- Design for distance and remote first: fixed left navigation, horizontal rails, clear focus at first render, visible focus state, and predictable arrows/OK/Back. Nothing should require a pointer or typing to reach the main action.
- Keep text readable at the project’s `960×540` TV QA viewport; body text target is at least 16 CSS px. Keep a safe overscan margin and allow visible controls to scroll fully into view.
- Detail dialog owns focus; closing restores focus to its opener. Back closes one layer at a time. Text fields must yield arrow keys to spatial navigation except when an explicitly entered editing mode handles them.
- Destructive actions are never initial focus or an ordinary step through a card rail. Remote actions must work with actual key events, not only click simulation.
- Voice appears only where hardware/native voice is available or a paired phone can supply it. Never display an inoperative microphone button.
- Avoid hover-only feedback, hover menus, swipe gestures, tiny metadata, dense chips and buttons near screen edges.
- Keep animation restrained and GPU-friendly. Focus communicates state; scale is subtle and cannot move adjacent targets unpredictably.

### Phone

- One bottom navigation bar: Home, Search, My List, Profile. Profile opens a menu; tapping the active profile label must not unexpectedly lock the app.
- One Search entry and one Filters entry. Search is accessible from the Search tab; filters open a single bottom sheet.
- Controls have at least 44×44 CSS px targets, account for safe-area insets, and remain usable in portrait and landscape.
- Avoid overlays that cover the active result or bottom navigation. Preserve scroll position when closing a sheet.
- Offline mode tells users what is cached, what is queued, and which household will receive queued changes after reconnect.

### Tablet

- Use a two-column adaptive layout when width supports it: stable navigation/filter rail plus results/detail area. At portrait widths, shift to mobile navigation and the single filter sheet.
- Use touch-sized controls and avoid stretching phone-sized cards across the screen. A selected title can occupy a side pane on landscape and a sheet in portrait.
- Make keyboard, trackpad and touch paths equivalent. Test external keyboard focus order and orientation changes.

### Laptop and desktop

- Use a persistent left rail, a top search field, one filter row, and editorial horizontal rails. Keep content within a readable max width on ultra-wide displays.
- Support Tab/Shift+Tab, visible focus, arrows where useful, `/` to focus search, Escape to close one layer, and screen-reader announcements for result/loading/error updates.
- Dialog focus is trapped while open and returned to the opener on close. Filters remain usable without a mouse.
- Do not claim that Vercel headers apply on GitHub Pages. The secured account experience needs one canonical origin with the API proxy and security headers.

### Installed web app

Treat iOS installed web app as its own test target. Verify Google sign-in redirect/popup behavior, cookie persistence, safe areas, offline queue and refresh on relaunch. Use a clear retry when the identity popup is blocked. Never convert auth failure into silent guest or unprotected server access.

## 6. Shared visual system

Retain project palette: canvas `#0e0d0b`, panels `#141210` / `#181613`, text `#f0ebe1`, muted `#b5ada0`, accent `#e66c49`, rating `#c9a461`, availability `#63b58b`. Define type, spacing, surface, focus, and motion tokens once and apply them across pages.

- Never theme an entire card by provider brand color. Provider colors can appear only in a small brand mark where legible and appropriate.
- No background blur, decorative motion, pill clusters, or floating buttons covering content.
- Text must never be below 12px; TV body text aims for 16px or more. Metadata can be compact on phones and laptop only when it remains legible and meets contrast requirements.
- Preserve title/artwork as the visual anchor. Failed artwork shows a quiet placeholder with title and no overlapping badges.
- Do not communicate availability, kids status, focus, or errors through color alone.
- Respect reduced motion. Focus transitions must remain quick, stable, and visible.

## 7. Platform-specific content and catalog guidance

The project is India-first and especially strong in Telugu discovery. Include Telugu, Hindi, English and mixed-language query interpretation; keep future language expansion data-driven. Treat regional services (aha, Sun NXT, ETV Win, Hoichoi) as first-class catalogue destinations. Global services (Netflix, Prime Video, Apple TV, MUBI, Lionsgate Play) must still be filtered by India-region evidence.

Provider metadata needs a source, region, last checked time and confidence. Catalog refresh should not turn unsupported or stale offers into direct links. Maintain aliases for mergers/rebrands (e.g., MX Player → Prime Video) so historical catalog records resolve to the current user path without duplicating providers.

No current catalog field may be treated as a reliable maturity rating unless its provenance is documented. If certification is unavailable, the UI and onboarding must say that kid filtering is limited and keep unknown-rated titles out of kids results.

## 8. Validation and research maintenance

For each UI release, verify layouts at `390×844` phone, `768×1024` tablet portrait and landscape, `1440×900` laptop, and `960×540` TV. Test TV with keys only. Add installed-web-app checks separately. Real TV tests must identify platform/model and browser/app version; emulator results do not stand in for hardware.

Before shipping an OTT change, check: provider name/alias, official listing availability, region, supported device, playback offer type, link destination, language metadata, certificate data, artwork rights, and error state. Review the key provider sources below at least once per release that changes provider behavior. Record the access date and any conflicting official sources.

## 9. Sources

- Netflix supported devices: https://help.netflix.com/en/node/14361
- Netflix audio/subtitle controls: https://help.netflix.com/en/node/372
- Netflix accessibility: https://help.netflix.com/en/node/116022/
- Amazon Prime Video mobile support and feature variation: https://digprjsurvey.amazon.com/csad/help/node/G8ANLDCRWUYS7LHR
- Amazon Prime Video smart-TV support: https://digprjsurvey.amazon.com/csad/help/node/GK4GR2DKAKDK92H9
- Amazon MX Player product transition: https://support.mxplayer.in/support/solutions/articles/43000788232-will-amazon-mx-player-be-discontinued-where-can-i-watch-amazon-mx-player-content-do-i-need-to-insta
- Amazon announcement of Prime Video / MX Player unification: https://www.aboutamazon.in/news/company-news/prime-video-mx-player-india-largest-streaming-service
- JioHotstar India compatible systems and terms: https://secure-media.hotstar.com/web-assets/prod/terms-production_IN.html
- ZEE5 supported devices/system requirements: https://helpcenter.zee5.com/portal/en/kb/articles/what-are-the-supported-devices-and-system-requirements
- ZEE5 TV activation support: https://helpcenter.zee5.com/portal/en/kb/articles/https-helpcenter-zee5-com-portal-en-kb-articles-how-do-i-watch-zee5-on-my-television-14-7-2023
- SonyLIV supported devices: https://help.sonyliv.com/categories/platform-support/articles/what-are-the-minimum-versions-device-model-supported-by-sony-liv-application
- SonyLIV TV activation: https://help.sonyliv.com/top-articles/how-do-i-login-on-tv
- aha device terms: https://www.aha.video/tc.html
- aha service/device overview: https://www.aha.video/about-us.html
- Sun NXT official app/product information: https://play.google.com/store/apps/details?gl=IN&id=com.suntv.sunnxt
- Hoichoi device/features overview: https://hoichoi.tv/about-us
- Apple TV compatible device guidance: https://support.apple.com/en-ie/102472
- Android TV navigation: https://developer.android.com/training/tv/get-started/navigation
- Android TV focus system: https://developer.android.com/design/ui/tv/guides/styles/focus-system
- Android TV layouts and 10-foot design: https://developer.android.com/training/tv/playback/compose/layouts
