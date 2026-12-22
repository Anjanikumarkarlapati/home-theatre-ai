# Home Theatre AI — Cross-device Design Thesis

**Version:** December 2026 · **Product:** household movie discovery and OTT handoff · **Detailed provider research:** [OTT_PLATFORM_GUIDELINES.md](OTT_PLATFORM_GUIDELINES.md)

## Thesis

Home Theatre AI is the calm, household-aware guide that answers **“What should we watch, and where can we watch it?”** across the services a family uses. It brings a fragmented, region-specific catalog into one readable discovery experience. The app is not a streaming service and must not imply that it controls provider playback, subscription entitlement, or device compatibility unless its evidence supports that claim.

One product identity spans TV, phone, tablet, laptop and installed web app. Interaction changes for the device. On TV, focus and distance are central. On phone, thumb reach and quick refinement matter. On tablet, browse and detail can share space. On laptop, keyboard and comparison density matter. Shared data, language, recommendation logic and visual tokens remain consistent.

## Product principles

1. **Household first.** A household owns synchronized data; adult Google accounts are members; profiles are viewing identities. Guest data stays local. Shared-screen UI avoids exposing personal identity details.
2. **Honest availability.** A provider match, a verified India offer and a playable offer on the current device are different facts. Show the strongest fact the data supports and make uncertainty legible.
3. **Regional discovery is core.** Telugu, Hindi and English are first-class; mixed-language queries are expected. Regional providers such as aha, Sun NXT, ETV Win and Hoichoi belong alongside global services.
4. **The next action is obvious.** A title card has one primary action. “Watch on …” requires a verified destination; otherwise show “Search …”. Keep like, save, rating and “not for me” secondary.
5. **TV is remote-native.** Every visible action can be reached with arrows, selected with OK and left with Back. Focus is visible on every screen and restored after dialogs.
6. **Privacy and family controls are truthful.** Guest is device-local, PIN is described as a screen lock, kid filtering relies on sourced certification, and unknown-rated titles are hidden in a kids profile.

## OTT platform strategy

Use provider-neutral cards and controls. The service registry is data; the app’s identity stays warm, quiet and consistent. Do not recolor a full card to match a service or reproduce any provider’s logo treatment, page layout or proprietary artwork.

Availability is an offer record with provider, territory, access type, evidence/source, freshness, confidence, optional device targets and safe destination. Access types distinguish included subscription, free-with-ads, add-on, rent, buy and live. Stale data moves to a search fallback. Brand color never carries the only meaning.

The catalogue treats the Indian provider set as extensible: Netflix, Prime Video, JioHotstar, ZEE5, SonyLIV, aha, Sun NXT, ETV Win, Apple TV, Lionsgate Play, MUBI, Vi Movies & TV, Hoichoi, YouTube and other verified services. Normalize aliases and mergers. MX Player is a transition alias toward Prime Video because the provider has announced the unification and discontinuation of some MX surfaces; never hard-code it as an enduring TV/web platform. Keep region-specific catalog claims explicit.

## Visual language

The Matinee Charcoal and Vermilion system keeps artwork readable in a dark room without turning the interface into a wall of black cards. Use canvas `#0e0d0b`, surfaces `#141210` and `#181613`, primary text `#f0ebe1`, muted text `#b5ada0`, primary action accent `#e66c49`, rating brass `#c9a461`, and availability moss `#63b58b`.

**Typography selection:** use Plus Jakarta Sans as the Latin UI family, in regular, medium, semibold and bold weights. This is already the project’s intended geometric sans and Figma describes it as versatile for UI/UX, mobile apps and digital products. Add Noto Sans Telugu and Noto Sans Devanagari as script fallbacks so titles, cast names and mixed-language search remain legible instead of falling through to an accidental device font. Keep JetBrains Mono for numeric diagnostics only, never for prose. Test mixed-script shaping, weights and line wrapping on Android TV WebView, iPhone, iPad and desktop browsers. This is a project recommendation, not a claim that one Latin typeface covers Telugu or Devanagari.

Keep the existing role palette. Apply Figma’s color guidance through a dominant canvas, secondary surfaces and a small action accent; use brass and moss only for their semantic roles. Test every text/background pair for WCAG AA, including focused, disabled and poster-placeholder states. Do not apply Netflix red or Apple system materials as the product theme. Create one token scale for type, spacing, radii, focus, borders and motion. Keep typography editorial but plain. Use clear title hierarchy, tabular numbers for counts and runtimes, and consistent sentence case. Minimum text is 12px everywhere; TV body copy aims for 16px or larger at 960×540. Availability and certification use text plus optional icon, never color alone.

No backdrop blur, decorative motion, pill clusters, floating content-covering controls, hover-only action, or poster badge collisions. Poster failure uses a clean title placeholder. Focus motion is short and stable. Reduced-motion preference removes nonessential transitions.

## Information architecture

Primary navigation is **Home · Search · My List · Profile**. One primary destination per item: one search surface, one filter surface, one profile menu. Keep navigation persistent on the surfaces where the platform supports it.

Home order is **Featured · Continue Watching · For You · other rails**. Each recommendation has a brief reason. Include editorial rails only when they help the household choose; avoid a long stack of near-duplicate genres or provider-logo shelves.

Search runs local matching while the viewer types. Enter, Ask, or completed speech starts conversational interpretation. Automatic pause submission requires at least three words and cancels the prior request. A single reply card explains the parsed intent and result fit; it can offer a few useful follow-ups and optional spoken playback. Guests retain local search and do not call account NLP endpoints.

## Device blueprints

| Surface | Navigation and layout | Detail and input | Acceptance focus |
| --- | --- | --- | --- |
| **TV / Google TV / Android TV / Fire TV** | Left rail; featured item then horizontal shelves; 10-foot spacing and overscan-safe content. | Full-screen detail; D-pad, OK, Back; phone remote or native voice where available. | At 960×540, large readable type, focus on first load, complete key-only path, no trap in fields/dialogs, destructive actions out of ordinary focus flow. |
| **Phone / iPhone** | Bottom bar with Home, Search, My List, Profile; safe areas; single-thumb reach. | Title detail as bottom sheet; one filters bottom sheet; tap and keyboard paths; mic only when functional. | At 390×844 portrait and landscape, targets ≥44×44px, no duplicated controls, no covered content, session and offline states clear. |
| **Tablet** | Adaptive navigation; two panes in landscape when useful, mobile navigation at narrow width. | Side detail pane landscape, sheet portrait; touch, keyboard and trackpad. | No stretched phone cards, reflow on orientation change, focus order preserved. |
| **Laptop / desktop** | Left rail, one top search field, one filter row, readable max-width content. | Centered dialog or detail pane; keyboard, pointer, trackpad. | 1440×900; Tab/Shift+Tab, visible focus, `/` search shortcut, Escape closes one layer and returns focus. |
| **Installed web app** | Same responsive IA and tokens. | Google GIS flow and session restore tested per OS/browser behavior. | Test separately on iOS installed mode and Android install; popup failure, cookie refresh, offline state and relaunch recovery. |

## Interaction contracts

- **Focus:** Every screen has a sensible initial focus. A modal traps focus and returns it to the opener. Back/Escape closes one layer. Text fields cannot capture arrow navigation indefinitely.
- **Card:** Title, year and provider data never overlap. The primary action is visually distinct; destructive controls are secondary and never focused by default.
- **Availability:** State provider and access type only when verified. If only a search destination is known, say so. If unknown, say “Availability not confirmed.” Do not claim “not streaming anywhere” from an incomplete catalog.
- **Errors:** Loading, empty, offline, unavailable and server-failure states tell the person what happened and the next action. Failed sign-in never silently falls back to an unprotected server session.
- **Remote:** Phone selects a named authorized TV. “Delivered” appears only after the TV acknowledges. A failed delivery remains retryable and cannot silently target another household.
- **Kids:** Filter by sourced, region-appropriate certification. Unknown certification is hidden in kids mode. If the catalog source is incomplete, explain the limitation rather than overclaim safety.
- **Voice:** Before first use, explain that audio and queries go to Google. Do not store audio. Use one concierge reply card. The model does not control fixed safety/availability copy.

## Quality bar and review

The required browser sizes are 390×844, 1440×900 and 960×540. Add 768×1024 tablet portrait/landscape checks. TV tests use keys only. Test Chrome, Edge, Firefox and Safari for desktop keyboard and visible focus. Test iPhone and installed web app separately. An emulator is not evidence of real-device behavior; record actual model, OS, browser and result for each hardware check.

Before an OTT release, review the provider matrix and links in [OTT_PLATFORM_GUIDELINES.md](OTT_PLATFORM_GUIDELINES.md), catalog freshness, offer type, region, link safety, artwork rights, language data, certification source and unavailable state. Treat device support as time-sensitive. Design review includes phone, laptop and TV wireframes/screenshots before a UI phase is built.

## Source and scope

The detailed provider table and official sources are in [OTT_PLATFORM_GUIDELINES.md](OTT_PLATFORM_GUIDELINES.md). Current provider pages document materially different device and plan constraints, so this thesis avoids universal claims such as “all services work on all TVs”. Key foundational guidance comes from [Android TV navigation](https://developer.android.com/training/tv/get-started/navigation), [Android TV focus](https://developer.android.com/design/ui/tv/guides/styles/focus-system), and [Android TV layout guidance](https://developer.android.com/training/tv/playback/compose/layouts).

For the Apple TV and Netflix comparative study, evidence table and selected design direction, see [APPLE_TV_NETFLIX_RESEARCH.md](APPLE_TV_NETFLIX_RESEARCH.md).
