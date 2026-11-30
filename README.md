# Home Theatre AI · Telugu Cinema TV Edition (v3.0)

Ad-free, Netflix-style **100% Telugu OTT cinema hub** hosted on GitHub Pages with a standalone Android TV app (`HomeTheatreAI.apk`).

## Key Capabilities
- **Butter-Smooth 60fps TV Navigation (`index.html`)**: Custom velocity-preserving `requestAnimationFrame` glide scroller (`glideScroll`), deterministic 2D D-pad spatial navigation across horizontal rails, GPU-composited card elevation, and a focus-trapped **Movie Detail Modal** (`OK` to inspect any title, `Back` to close).
- **Netflix-Style Telugu Moods**: Dedicated mood filter bar and rails for **Comedy**, **Thriller**, **Adventure & Action**, **Feel-Good & Romance**, **Family & Drama**, **Horror & Chills**, and **2000s Golden Telugu Classics (2000–2009)**.
- **Monthly Telugu Releases Explorer (`Scrapling` + `TMDB`)**: Scrapes all 12 months of current-year Telugu releases (highlighting the current month) and merges with TMDB & JustWatch India so users can browse every month and select any title.
- **X, Instagram & Reddit Social Pulse (`Agent Reach` + `social_pulse.py`)**: Combines Bayesian vote shrinkage (preventing Day-1 PR/fan-brigading distortion) with X (`#TeluguOTT`) buzz, Instagram Reels rewatchability, and Reddit (`r/tollywood`, `r/MoviesTelugu`) word-of-mouth. See [docs/AGENT_REACH_INSIGHTS.md](docs/AGENT_REACH_INSIGHTS.md).
- **Standalone Android TV App (`android-tv-app/`)**: Hardware-accelerated WebView TV app that launches movies directly in **Netflix, Amazon Prime Video, JioHotstar, aha, SonyLIV, ZEE5, Sun NXT, ETV Win, and YouTube TV**.
