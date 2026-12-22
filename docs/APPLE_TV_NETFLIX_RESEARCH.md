# Apple TV and Netflix: Cross-ecosystem UX Research

**Research date:** 22 December 2026

**Purpose:** Select reusable discovery, navigation, typography and color principles for Home Theatre AI across TV, phone, tablet and laptop.
**Method:** Public provider support pages, public Apple Human Interface Guidelines, Figma’s public design resources and the project’s current design tokens. No private APIs, credentials, app binaries, decompilation or traffic inspection were used.

## Executive decision

There is no single winner across every surface. Use a **Netflix-led discovery model with Apple-led interaction discipline**:

- From Netflix, take the easy-to-find content destinations, a clear route back to navigation, a personal saved/continue-watching destination, visible title context and recommendations that respond to viewer actions.
- From Apple, take the platform-aware focus model, restrained visual hierarchy, consistent resume/watchlist behavior where integrations support it, and phone-assisted TV setup/sign-in.
- Keep Home Theatre AI’s own warm charcoal and vermilion system. Do not reproduce Netflix’s red identity, Apple’s Liquid Glass, either service’s artwork treatment, or their screen composition pixel-for-pixel.

For type, keep **Plus Jakarta Sans** for Latin text and add **Noto Sans Telugu** and **Noto Sans Devanagari** as language-script fallbacks. For color, keep the project’s existing semantic palette and use Figma’s ratio guidance as a hierarchy check, not as a reason to replace the palette. The concrete tokens and implementation constraints are in [DESIGN_THESIS.md](DESIGN_THESIS.md).

## Scope and confidence

“Apple TV” refers to three related but distinct things: Apple TV hardware/tvOS, the Apple TV app, and the Apple TV subscription service. Device support, purchase capability and available content vary by country and device. Netflix likewise varies interface rollout by device capability and region. The findings below are official product documentation, not a usability study or a pixel-level audit of every app build. Scores are design heuristics based on documented behavior, not measured performance or user research.

The user-invoked `reverse-engineer` skill requires written authorization from a system owner before probing or extracting from third-party applications. That authorization was not supplied. The research therefore uses public product/help information and documented platform guidance only.

## Ecosystem map

| Ecosystem | TV | Phone and tablet | Laptop | Cross-device behavior / constraints |
| --- | --- | --- | --- | --- |
| **Apple TV app / tvOS** | Apple TV hardware, selected Smart TVs and streaming devices; remote/focus navigation. On TV, feature and purchase controls depend on the particular device. | Apple TV app on iPhone/iPad; menu categories and services vary by platform and region. Android has Apple TV app support, with some categories unavailable. | Apple TV is available in a supported browser at `tv.apple.com`; Mac also has Apple TV app support. | Apple documents resuming on another device. On some TV/streaming platforms, buying/renting/subscribing must happen on a different supported device. Subscription access, channel subscriptions, rental and purchase are separate offers. |
| **Netflix** | Supported Smart TVs, Apple TV, Fire TV, Chromecast, Roku and many manufacturer platforms. A new TV layout is available on most compatible TV devices; older/incompatible devices may retain a prior layout. | Android/iOS phones and tablets. The current mobile help describes bottom navigation for Home, Clips (region-dependent), Search and My Netflix, plus top shortcuts and filters. Downloads, playback and other features differ by device and title. | Netflix.com is supported on computers through compatible browsers; desktop content and controls do not have to mimic mobile. | Profile personalization influences home/search. Household checks and device verification may introduce phone-to-TV QR steps. Do not assume Netflix contributes its watchlist or history to Apple TV app queues. |

### Apple TV: observable interaction model

- **TV:** Apple’s public guide describes featured content, a Continue Watching row, title pages with play, purchase/rent or preorder when supported, watchlist, episodes, trailers and related details. The tvOS focus system is fundamental: every interactive item must be reachable with remote/controller direction and have clear focus feedback. The Apple sign-in flow can offer phone QR scan/code entry or manual remote entry.
- **Phone:** bottom tab navigation gives quick access to search, Apple TV and other available sections. This is a useful mobile-native pattern, but Home Theatre AI should use its own four destinations (Home, Search, My List, Profile), not copy Apple’s tab names.
- **Tablet:** Apple documents a broader tab/category arrangement on iPad. This supports using available width for browse and detail together, while changing back to a single-column/sheet layout in portrait.
- **Laptop/web:** the service is accessible through a browser. The web experience is a distinct target; verify account, playback, region and browser compatibility instead of assuming parity with native Apple hardware.
- **Important limitation:** Apple states that some devices cannot make purchases in-app. Apple also separates its subscription from third-party-branded services and rental/purchase offers. A Home Theatre AI offer must say where/how the viewer can watch, not merely show the Apple TV app logo.

### Netflix: observable interaction model

- **TV:** Netflix’s current help describes a top menu for shows, movies, games, My Netflix and profiles. Back returns quickly to that menu from the homepage. The service consolidated My List, Continue Watching, watched/loved titles and reminders in My Netflix. The redesigned home responds to actions such as watching trailers or rating titles. Layout availability depends on device capability and rollout.
- **Phone/tablet:** current help describes bottom navigation for Home, Clips (not all regions), Search and My Netflix, plus top content-type/category shortcuts and notifications. This gives reachability for common destinations and leaves the content viewport available for browsing. It is not a universal requirement for Home Theatre AI, which has a fixed four-item bottom navigation contract.
- **Laptop:** Netflix supports computer browsers and search/browse. Use desktop width for keyboard operation, comparison and richer metadata; don’t stretch a mobile bottom bar across desktop.
- **Search:** official guidance says users can search names, titles, genres, original languages, audio languages and quality terms, and that profile maturity/language settings affect results. This validates query breadth and transparent household/profile filtering, but Home Theatre AI must separate catalog facts from provider-specific playback facts.
- **Important limitation:** some title languages, maturity controls, mobile downloads, interface shortcuts and features vary by profile/device/region. The new TV experience is not guaranteed on every older device.

## Comparative scoring (heuristic synthesis)

Scale: 1 = weak or undocumented for this criterion, 5 = especially strong in public documentation. This score ranks patterns for this product, not the complete quality of either service.

| Criterion | Apple TV | Netflix | Home Theatre AI decision |
| --- | ---: | ---: | --- |
| TV focus / remote interaction | 5 | 4 | Follow focus requirements from Apple/tvOS and Android TV. Every focusable action is reachable and visible; use project `spatialNav.ts`. |
| Fast discovery destinations | 4 | 5 | Use a small persistent set of top-level destinations and direct route back to nav. Do not add many provider-specific nav categories. |
| Personal viewing continuity | 5 | 5 | Put Continue Watching near the top; keep saved items in one place. Scope all records by household/profile. |
| Search breadth / intent | 4 | 5 | Search by title, person, language, genre/mood, runtime and provider; show understood filters and let the user correct them. |
| Clear offer/transaction state | 3 | 3 | Make this a differentiator: distinguish included, free-with-ads, add-on, rent/buy, live and unverified; label region and confidence. |
| Phone-to-TV handoff | 5 | 4 | Build an explicit authenticated device activation/remote flow and require visible TV identity plus an approval step. |
| Cross-device consistency | 5 | 4 | Keep the data model and visual tokens stable; adapt navigation and density rather than shrinking the TV layout onto phones. |

## Selected Home Theatre AI design thesis

### Navigation and home

- **TV:** a left rail with Home, Search, My List and Profile. Keep rail focus predictable and restore the last sensible item after title detail. Home begins with the featured title, then Continue Watching, then For You, then other rails. Use the remote’s Back action to return from detail or deeper navigation in one step.
- **Phone:** bottom navigation with the same four destinations, at least 44×44px targets and safe-area handling. Profile opens a menu. One search surface and one filter sheet only.
- **Tablet:** keep the same destinations; use a two-pane browse/detail layout in landscape and phone-style navigation/sheet in portrait.
- **Laptop:** left rail, top search field and one filter row. Keep keyboard focus obvious, support Tab/Shift+Tab, `/` to focus search and Escape to close one layer.
- Avoid auto-playing title previews or motion that competes with text and artwork. If previews are introduced later, provide a preference and test bandwidth/TV performance.

### Cards, detail and trust

- A card shows a strong title/art image, title, release year and one short reason for recommendation. Show provider availability with a legible text label, optional small logo and access type. Never render a strip of logos as the only explanation.
- Title detail uses a full-screen TV view, a phone bottom sheet, and a centred dialog or detail pane on laptop/tablet. The first action is Play/Watch on only when destination and offer are current and verified. Otherwise use “Search provider” or “Availability not confirmed.”
- Preserve title-specific audio/subtitle language metadata when known. Distinguish original audio, dubbed audio and subtitles. Hide unknown-certification titles from kids profiles.
- The primary CTA uses Home Theatre AI vermilion. Provider identity is secondary and never changes the entire card color.

### Search and recommendation explanation

- Keep one search input per surface, with local results as the person types. Natural-language submit happens on Enter/Ask/end-of-speech; pause-triggered submit requires at least three words and cancels the previous request.
- Allow requests such as “Telugu family comedy under two hours on Prime” and follow-ups such as “only on Netflix” or “make it Hindi”. Show a concise parsed interpretation and editable active filters.
- Provide concrete, short recommendation reasons (“Because you rated …”) and separate sponsored/editorial prominence from personalization. Do not present a provider’s popularity label as a project score.
- Keep My List and Continue Watching easy to find. Explain whether each saved item is local guest data or household-synced data.

### Sign-in and TV handoff

- Use the project’s Google sign-in in a regular browser. Never put Google web sign-in inside an Android WebView.
- TV shows a one-time user code and QR plus an obvious expiry and refresh action. Phone scans/opens activation, signs in, sees TV name/type/request time and must approve explicitly. QR contains only the verification URL and user code. Approval is never automatic.
- A phone remote first chooses a household TV and shows the destination name. A command is labelled delivered only after TV acknowledgement.
- Provide a guest path with clear local-only behavior. If sign-in or the backend fails, explain it and provide retry; do not report cloud protection or silently create a server session.

## Typography recommendation

Figma’s 2026 font material describes Plus Jakarta Sans as a geometric sans suited to UI/UX and mobile apps and recommends choosing versatile families, legible sizes and language coverage. The project already declares Plus Jakarta Sans for Latin text. Keep it and make the missing script coverage explicit:

```css
font-family:
  "Plus Jakarta Sans",
  "Noto Sans Telugu",
  "Noto Sans Devanagari",
  ui-sans-serif,
  system-ui,
  sans-serif;
```

Use 400 for reading, 500 for labels, 600 for card/title emphasis and 700 for the TV hero/section title. Do not use all caps for long labels. Use a single consistent family strategy across English, Telugu, Hindi and mixed strings. Load only required language subsets/weights and test fallback while fonts are blocked/offline. Figma’s font article recommends legibility, versatility and multilingual coverage; its color article recommends testing each text/background pair instead of trusting a palette swatch.

| Token | Phone | Tablet/laptop | TV at 960×540 | Use |
| --- | ---: | ---: | ---: | --- |
| Hero title | 28–34px | 34–48px | 36–48px | One or two lines, strong weight |
| Screen/section heading | 22–28px | 24–32px | 26–34px | Section and dialog heading |
| Body / synopsis | 15–17px | 16–18px | 16–20px | Comfortable reading line length |
| Metadata / labels | 12–14px | 13–15px | 14–16px | Avoid under 12px anywhere |
| Buttons / navigation | 14–16px | 15–17px | 16–20px | Medium/semibold, explicit labels |

Apple HIG publishes native tvOS point-size recommendations (default 29pt, minimum 23pt). Do not convert those values mechanically to CSS pixels for a WebView; use them as a strong warning against tiny TV copy and confirm legibility on real hardware at viewing distance.

## Color recommendation

**Keep the existing Matinee Charcoal and Vermilion palette.** It is more ownable for Home Theatre AI than copying Netflix’s bright red or Apple’s glass/material language, and it keeps poster art in front. The selection follows Figma’s design-basics guidance to assign color clear roles, maintain hierarchy and test contrast. Treat 60/30/10 as a starting proportion, not a literal per-screen quota.

| Role | Selected token | Application |
| --- | --- | --- |
| Main canvas | `#0e0d0b` | Broad background / dark viewing context |
| Secondary surface | `#141210` | Navigation and content surfaces |
| Elevated/card surface | `#181613` / `#1b1916` | Detail, menus and cards; add borders for separation |
| Main text | `#f0ebe1` | Titles and core labels |
| Secondary text | `#b5ada0` | Metadata and supporting copy |
| Primary action/focus | `#e66c49` / `#f2d08a` | Key action vs visible keyboard/D-pad focus |
| Rating | `#c9a461` | Rating value with a text/icon label |
| Availability/positive state | `#63b58b` | “Available”/positive state with text label |

Keep these as semantic tokens. Don’t use moss as the only available signal or brass as the only rating signal. Verify all color pairs, focus states, disabled states and poster placeholders with a contrast checker, in light from the screen and on real TV panels. Avoid blur/material overlays because the project needs stable contrast and the user has explicitly requested no background blur.

## What not to copy or assume

- Netflix’s logged-in personalized content and home rails. We cannot infer exact ranking from public docs, and copying its cards/navigation would weaken the product identity.
- Apple’s Liquid Glass, system components or iconography as web styling. Apple’s HIG documents native-platform behavior; Home Theatre AI is a responsive web app plus WebView.
- Apple TV app “Up Next” completeness across every provider. Cross-service contribution is provider dependent; Netflix watch history/list must remain its own data unless supported and explicitly verified.
- Feature parity across device classes. Apple says purchases may be unavailable on some TVs; Netflix UI rollout is device-dependent; some service sections vary by region. Keep separate support state per platform and territory.
- Provider availability, content rights or video quality based on an app logo, title poster or search result. Keep evidence and last-checked time with each offer.
- Native tvOS behavior as a substitute for Android/Google TV and Fire TV testing. Shared design principles do not prove identical remote behavior.

## Design review checklist

- [ ] Main destinations are reachable quickly and named consistently on all surfaces.
- [ ] TV works with D-pad/OK/Back only; focus is visible on every screen, dialogs restore focus, and no text field traps arrow navigation.
- [ ] Phone uses one search, one filter entry and a reachable profile menu; touch targets are at least 44×44px.
- [ ] Tablet layout adapts to both orientations; laptop has visible keyboard focus.
- [ ] Typography includes Telugu/Hindi fallback, works offline/fallback, and never renders below 12px; TV body stays readable at 960×540.
- [ ] Availability/access type is explicit and sourced; unknown certification is hidden for kids profiles.
- [ ] Every palette pair is contrast-checked; focus and errors use more than color alone.
- [ ] Wireframes/screenshots are reviewed at 390×844, 1440×900 and 960×540 before UI implementation; real hardware checks are separately reported.

## Sources

### Figma design resources

- [Figma Design Basics](https://www.figma.com/resource-library/design-basics/)
- [Figma: Best fonts for websites (2026)](https://www.figma.com/resource-library/best-fonts-for-websites/)
- [Figma Font Library: Plus Jakarta Sans](https://www.figma.com/fonts/plus-jakarta-sans/)
- [Figma: Color combinations](https://www.figma.com/resource-library/color-combinations/)
- [Figma: Responsive website design](https://www.figma.com/resource-library/responsive-website-design/)
- [Figma: Design tokens workflow](https://www.figma.com/resource-library/how-to-use-design-tokens-in-figma/)

### Apple public guidance

- [Apple TV app at a glance](https://support.apple.com/en-euro/guide/tvapp/atvb438d254c/web)
- [Find things to watch in the Apple TV app](https://support.apple.com/guide/tv/find-things-to-watch-atvb7d7bec9f/27/tvos/27)
- [Navigate the Apple TV app](https://support.apple.com/en-gb/guide/tvapp/atvb5e608b5e/1.0/web/1.0)
- [Apple TV app on Smart TVs and streaming devices](https://support.apple.com/en-asia/guide/tvplus/apda10aaed81/1.0/web/1.0)
- [Apple TV app in a web browser](https://support.apple.com/en-tm/guide/tvplus/apdc0cb7ad64/web)
- [Apple TV app sign-in via mobile QR](https://support.apple.com/en-us/102472)
- [Apple HIG: Designing for tvOS](https://developer.apple.com/design/human-interface-guidelines/designing-for-tvos/)
- [Apple HIG: Focus and selection](https://developer.apple.com/design/human-interface-guidelines/focus-and-selection/)
- [Apple HIG: Typography](https://developer.apple.com/design/human-interface-guidelines/typography)

### Netflix public guidance

- [Netflix new TV experience and layout](https://help.netflix.com/en/node/321880164349028)
- [Netflix mobile layout and navigation](https://help.netflix.com/en/node/575087423404644)
- [Netflix search and browse](https://help.netflix.com/en/node/47765)
- [Netflix profile management](https://help.netflix.com/en/node/10421)
- [Netflix supported devices](https://help.netflix.com/en/node/14361)
- [Netflix access to iPhone/iPad features](https://help.netflix.com/en/node/23927)
- [Netflix My List](https://help.netflix.com/en/node/10523)
