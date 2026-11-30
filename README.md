# Home Theatre AI

Ad-free weekly India OTT movie board hosted on GitHub Pages with a native Android TV launcher app (`HomeTheatreAI.apk`).

## How It Works
- **Weekly Feed (`generate_feed.py` + `.github/workflows/weekly-update.yml`)**: Runs every Sunday at `18:00 UTC` via GitHub Actions, fetches new 14-day India OTT drops and profile picks from TMDB + JustWatch India, and updates `index.html`.
- **Android TV Wrapper (`android-tv-app/` + `.github/workflows/build-apk.yml`)**: Compiles a lightweight WebView APK with a Leanback TV banner that loads `https://anjanikumarkarlapati.github.io/home-theatre-ai/` and launches Netflix, Amazon Prime Video, JioHotstar, SonyLIV, and aha directly to the selected movie.
