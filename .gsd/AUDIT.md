# TV Screen Quality Audit — 2026-12-11

Scored 1–5 against the 10-foot use case: readable at distance, one clear action, remote-first,
honest data. Research basis: Netflix help/tech blog, Prime Video case study, Disney Streaming
interview, Arvester personalisation study, and Reddit threads on repeat recommendations.

| # | Screen | Score | What is good | What hurts |
|---|---|---|---|---|
| 1 | Header + mood/filter bar | 4 | D-pad rows, number hotkeys, Easy mode, OTT logos | Dense on mobile; two rows before content |
| 2 | Hero billboard | 4 | One Play CTA, backdrop, match + badge | Eyebrow copy competes with the title |
| 3 | Just Added rail | 5 | Daily, Telugu-first, New badge, honest stamp | None blocking |
| 4 | New OTT rail | 4 | Platform coverage is clear | Subtitle was an 8-brand list (now shortened) |
| 5 | Month spotlight | 3 | Streaming-first ordering | Long title; count-only value |
| 6 | Social trending | 3 | Community signal is unique | “Trending” without a visible reason |
| 7 | Mood rails (7) | 4 | Classifier-ranked, diverse, all genres | Subtitle jargon was high (now plain) |
| 8 | 2000s classics | 4 | Clear era promise | None blocking |
| 9 | My Library + For You | 2 → 5 | Local, private, explainable | **Oldest watch weighted highest; no ignore; additive scores inflated broad titles** (fixed) |
| 10 | Monthly explorer | 3 | Every month, counts | Dense grid; 12 tabs |
| 11 | Insights section | 2 | Explains the engine | Developer-facing on a viewer screen; Easy mode hides it |
| 12 | Search overlay | 4 | Classifier query, in-page | No recent searches |
| 13 | View All | 4 | Lazy chunks of 32 | No sort control |
| 14 | Movie modal | 4 | 2D D-pad, OTT actions, classifier panel | Now has **Not for me** |
| 15 | Phone pair overlay | 4 | Solves dead TV mic | Setup copy is technical |
| 16 | Helper dock | 5 | Live key hint inside safe zone | None |
| 17 | Genre showcase | 4 | Full-page genre view | Entry is buried in chips |
| 18 | Easy mode | 4 | Bigger targets, less chart noise | Toggle placement in filter bar |

## Recommendation defects found (and fixed)

1. **Stale taste dominated.** `tasteProfile()` iterated the watched Set in insertion order
   (oldest first) and gave the highest recency weight to index 0. Newest watches now lead.
2. **“Because you watched” named the oldest title.** The subhead used `libWatched[0]`; now uses
   the most recent watch.
3. **Additive scoring rewarded breadth.** A title with many genres/moods outranked a closer
   match. Replaced with cosine similarity over the mood vector and genre profile.
4. **No era or platform affinity.** Added decade affinity and the household’s most-launched OTT
   (recorded on every launch).
5. **No “not interested.”** Reddit’s top request. Added a modal button, persistent ignore list,
   global filtering, and a Reset Hidden control.
6. **Repeated full-catalog scans.** Cached `CATALOG_LIST` once and reused it in the hot paths.

## Not done on purpose

- Cross-rail de-duplication (rows are curated, repetition across rows is intentional).
- A cold-start taste survey (the library already is the survey; one press to seed it).
- Lazy-rendering hidden month panels (large win, high regression risk on the scroll tests).
- Likes/dislikes taxonomy (one honest “Not for me” beats a half-built rating system).
