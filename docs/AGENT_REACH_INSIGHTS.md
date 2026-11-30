# Agent Reach Research Plan & Recommendation System Upgrade Report

## 1. User-Benefit Plan (Agent Reach + Scrapling + Astryx Architecture)

Using **Agent Reach** (`Panniantong/Agent-Reach`), **Scrapling** (`D4Vinci/Scrapling`), and **Astryx** (`meta/astryx`) design principles, we audited developer forums (Hacker News RecSys discussions, Android TV D-pad spatial navigation guides, WebView ScrollView issue trackers) alongside Telugu cinema communities across **Reddit** (`r/tollywood`, `r/MoviesTelugu`), **X** (`#Tollywood`, `#TeluguOTT`), and **Instagram Reels**.

### Core Goals for Living-Room TV Viewers
1. **Zero-Stutter 60fps TV Remote Navigation**: Replace tall vertical 3-column grids with Netflix-style horizontal poster rails, a velocity-preserving `requestAnimationFrame` lerp scroll engine (`glideScroll`), and deterministic 2D D-pad row memory.
2. **100% Authentic Telugu Cinema ("Netflix, but Purely Telugu")**: Eliminate non-Telugu filler and expand India OTT coverage across **Netflix, Amazon Prime Video, JioHotstar, aha, SonyLIV, ZEE5, Sun NXT, and ETV Win**.
3. **Mood-First Couch Discovery**: Let viewers filter or browse dedicated rails by mood—**Comedy**, **Thriller**, **Adventure & Action**, **Feel-Good & Romance**, **Family & Drama**, **Horror & Chills**, and **2000s Golden Classics**.
4. **Complete Monthly Telugu Calendar & Title Selector**: Combine Scrapling's live 12-month Wikipedia Telugu release parser with TMDB & JustWatch India so every monthly release (especially the current month) is listed and selectable via a TV-remote-friendly **Movie Detail Modal**.

---

## 2. Critical Shortcomings Identified & How We Solved Them

| Source Channel | Critical Shortcoming Identified | Architectural Fix Implemented |
| :--- | :--- | :--- |
| **X (`#Tollywood`, `#TeluguOTT`) & `r/tollywood`** | **Star-PR & Day-1 Brigading Bias**: Coordinated fan wars and paid hashtags inflate raw `popularity` and polarize early 10/10 vs 1/10 ratings, burying rooted Telugu stories (*35 Chinna Katha Kaadhu*, *Balagam*, *Masooda*, *Garividi Lakshmi*). | **Bayesian Shrinkage (`m=55` prior) + Anti-PR Cap**: Dampens low-vote 10/10 outliers and caps raw popularity spikes unless backed by sustained community word-of-mouth. |
| **Instagram Reels & Hacker News RecSys** | **Quality vs. Rewatchability / Mood Blindness ("Friday Night Problem")**: Single scores treat heavy tragedies identically to comfort comedies; Instagram Reels proves Telugu comedy & song rewatchability (*Athadu*, *Manmadhudu*, *Venky*, *Ee Nagaraniki Emaindi*) is an independent axis. | **Orthogonal Telugu Mood Rails + IG Rewatch Index**: Explicit mood classification (`comedy`, `thriller`, `adventure`, `romance`, `family`, `horror`, `classics_2000s`) plus per-title Instagram Reels rewatch scoring. |
| **RecSys Developer Forums & TMDB** | **Cold-Start Blindness on Monthly New Releases**: Brand-new monthly releases have `<15` votes for weeks, causing standard `vote_count.gte` filters to drop current-month theatrical and fresh OTT titles. | **Scrapling + TMDB Hybrid Monthly Pipeline**: Scrapes all 12 months of `List_of_Telugu_films_of_2026` via `Scrapling` and merges with TMDB + JustWatch without vote-count penalties. |
| **`r/MoviesTelugu` & Indian OTT Catalogs** | **OTT Fragmentation & 2000s Vault Gaps**: Iconic 2000–2009 Telugu hits (*Nuvvu Naaku Nachav*, *Okkadu*, *Pokiri*, *Bommarillu*, *Anand*, *Godavari*, *Magadheera*) are split across JioHotstar, Prime, aha, Sun NXT, ZEE5, and ETV Win. | **8-Platform Provider & Deep-Link Engine + 2000s Classics Vault**: Added ZEE5, Sun NXT, and ETV Win alongside Netflix, Prime Video, JioHotstar, aha, and SonyLIV with direct Android TV deep-links. |
| **Android TV Developer Forums** | **WebView Spatial Navigation Traps & Back-Key Exit**: Tall cards clip posters off-screen on 1080p/4K TVs, D-pad Right jumps across adjacent rows, and pressing TV Back on an overlay exits the app. | **2D `data-tv-row` Spatial Controller + `pushState` Modal Trap**: Locks left/right inside the active rail, remembers column position across vertical rails, enables GPU WebView hardware layers, and binds TV `Back` to close the selected Movie Detail Modal cleanly. |
