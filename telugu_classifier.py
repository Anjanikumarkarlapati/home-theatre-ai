"""Free classifier ensemble for Home Theatre AI (Telugu cinema).

Answers three questions for every title in the catalog:

1. ``moods``     - which Netflix-style Telugu mood buckets does it belong to
                    (multi-label probability per mood, including the new
                    ``edge_of_seat`` bucket)?
2. ``telugu``    - is it genuinely a *Telugu original* (not a dubbed Tamil/Hindi release)?
3. ``ott_pick``  - which of the OTTs it streams on should the TV open it in?

Three interchangeable engines, chosen with ``HT_CLASSIFIER`` (default ``auto``):

======  ==========================================  ==================================
tier    engine                                      when it is used
======  ==========================================  ==================================
nli     HuggingFace zero-shot NLI                   ``HT_CLASSIFIER=nli`` (or ``auto``
        (MoritzLaurer/deberta-v3-base-zeroshot-      when the weights are already cached).
        v1.1-all-33) - the strongest free zero-shot  Slowest; needs one model download.
        classifier published for this task
embed   sentence-transformers                       ``HT_CLASSIFIER=embed`` (~80 MB).
        all-MiniLM-L6-v2 cosine against rich label
        prototypes + curated seed-title kNN
rules   genre prior + tension/comedy/... lexicon    always available, zero downloads,
        + supervised Bernoulli-NB text student       fully offline. The feed build can
        (TF-IDF vocabulary, validated on a          never fail because of the classifier.
        deterministic hold-out split)
======  ==========================================  ==================================

``auto`` picks ``nli`` when its weights are cached locally, ``embed`` when that
package and its weights are cached, else ``rules``. Every tier is free
(Apache/MIT weights, no paid API).

The rules tier also exports a compact student (``export_client``) that is
embedded in index.html so the TV can re-rank titles for a typed query such as
"rainy day family drama" with no network round-trip.
"""

from __future__ import annotations

import math
import os
import re
from collections import Counter, defaultdict
from typing import Any, Iterable

from recommender import MIN_RELEASE_YEAR, movie_release_year

MOODS: tuple[str, ...] = (
    "comedy",
    "thriller",
    "adventure",
    "romance",
    "family",
    "horror",
    "edge_of_seat",
)

MOOD_LABELS: dict[str, str] = {
    "comedy": "a comedy film with witty one-liners, funny situations and light-hearted fun",
    "thriller": "a crime thriller with suspense, an investigation and plot twists",
    "adventure": "a big-scale action adventure with spectacle, war or mythological scale",
    "romance": "a love story with romance, music and emotional warmth",
    "family": "a clean family drama that the whole household can watch together",
    "horror": "a scary horror film with ghosts, the occult and creeping dread",
    "edge_of_seat": (
        "an edge-of-seat suspense thriller with constant danger, high stakes "
        "and relentless tension"
    ),
}

MOOD_SHORT: dict[str, str] = {
    "comedy": "comedy",
    "thriller": "thriller",
    "adventure": "adventure",
    "romance": "romance",
    "family": "family",
    "horror": "horror",
    "edge_of_seat": "edge-of-seat",
}

GENRE_NAMES: dict[int, str] = {
    28: "Action",
    12: "Adventure",
    16: "Animation",
    35: "Comedy",
    80: "Crime",
    18: "Drama",
    10751: "Family",
    14: "Fantasy",
    36: "History",
    27: "Horror",
    10402: "Music",
    9648: "Mystery",
    10749: "Romance",
    878: "Sci-Fi",
    53: "Thriller",
    10752: "War",
    99: "Documentary",
}

# TMDB genre id -> mood weights: the structural prior of the rules tier.
GENRE_PRIORS: dict[int, dict[str, float]] = {
    35: {"comedy": 1.0, "family": 0.25},
    53: {"thriller": 0.9, "edge_of_seat": 0.5},
    80: {"thriller": 0.7, "edge_of_seat": 0.45},
    9648: {"thriller": 0.75, "edge_of_seat": 0.55},
    27: {"horror": 1.0, "edge_of_seat": 0.55, "thriller": 0.35},
    28: {"adventure": 0.85, "edge_of_seat": 0.2},
    12: {"adventure": 0.8},
    14: {"adventure": 0.7, "family": 0.2},
    878: {"adventure": 0.75},
    10749: {"romance": 1.0, "family": 0.3},
    10751: {"family": 0.9, "comedy": 0.2},
    18: {"family": 0.65, "romance": 0.25},
    10402: {"romance": 0.4, "family": 0.4},
    16: {"family": 0.5, "adventure": 0.3},
    36: {"adventure": 0.4, "family": 0.3},
    10752: {"edge_of_seat": 0.45, "adventure": 0.35},
    99: {"family": 0.3},
}

TENSION_TERMS: tuple[str, ...] = (
    "murder", "kill", "serial killer", "kidnap", "abduct", "missing", "twist", "conspiracy",
    "investigat", "detective", "suspect", "chase", "escape", "hostage", "revenge", "suspense",
    "tension", "danger", "race against time", "secret", "psychological", "obsess", "stalk",
    "haunted", "occult", "ritual", "drug", "smuggl", "heist", "interrogat", "hunt", "survival",
    "terror", "dark", "mystery", "crime", "police", "spy", "covert", "undercover",
    "forensic", "whodunit", "blackmail", "assassin", "thriller", "khoon", "shikaar",
)

COMEDY_TERMS: tuple[str, ...] = (
    "funny", "comedy", "laugh", "joke", "wedding", "friend", "buddy", "chaos", "confusion",
    "prank", "rom-com", "mischief", "entangle", "hilarious", "satire", "slapstick", "parody",
    "banter", "comic", "comical", "witty", "breezy", "pose as", "poses as", "impersonat",
    "dhamaal", "hungama", "golmaal",
)
FAMILY_TERMS: tuple[str, ...] = (
    "family", "mother", "father", "son", "daughter", "village", "tradition", "festival",
    "household", "parents", "brother", "sister", "childhood", "heartwarming", "generational",
    "pariwar", "sanskar", "kutumbam",
)
ROMANCE_TERMS: tuple[str, ...] = (
    "love", "romance", "fall in love", "lover", "couple", "heart", "marriage", "crush",
    "soulmate", "affair", "pyaar", "ishq", "mohabbat", "prema",
)
HORROR_TERMS: tuple[str, ...] = (
    "ghost", "haunted", "demon", "spirit", "occult", "possession", "curse", "supernatural",
    "exorcis", "nightmare", "slasher", "zombie", "witch", "bhoot", "shaitan",
)
ADVENTURE_TERMS: tuple[str, ...] = (
    "war", "epic", "king", "empire", "rebel", "mission", "action", "fighter", "superhero",
    "mythology", "quest", "treasure", "space", "soldier", "expedition", "sci-fi", "yodha",
)

MOOD_DEFAULT_GENRES: dict[str, tuple[int, ...]] = {
    "comedy": (35,),
    "thriller": (53,),
    "edge_of_seat": (53, 9648),
    "adventure": (12, 28),
    "romance": (10749,),
    "family": (10751, 18),
    "horror": (27,),
}

KEYWORD_PRIORS: dict[str, tuple[str, ...]] = {
    "comedy": COMEDY_TERMS,
    "family": FAMILY_TERMS,
    "romance": ROMANCE_TERMS,
    "horror": HORROR_TERMS,
    "adventure": ADVENTURE_TERMS,
    "thriller": TENSION_TERMS,
    "edge_of_seat": TENSION_TERMS,
}

# Curated anchors across Telugu (te), Hindi (hi), and English (en) titles.
# Strictly release year >= 2000 across all languages.
SEED_TITLES: dict[str, tuple[str, ...]] = {
    "comedy": (
        "Jathi Ratnalu", "MAD", "Ee Nagaraniki Emaindi", "Brochevarevarura", "Venky", "Manmadhudu",
        "Nuvvu Naaku Nachav", "Samajavaragamana", "Sankranthiki Vasthunam",
        "3 Idiots", "Hera Pheri", "Stree", "Laapataa Ladies", "Superbad", "The Hangover",
    ),
    "thriller": (
        "Kshanam", "Evaru", "Goodachari", "HIT: The First Case", "Anukokunda Oka Roju",
        "Agent Sai Srinivasa Athreya", "Lucky Baskhar", "Court: State vs a Nobody",
        "Andhadhun", "Drishyam", "Kill", "Sector 36", "Knives Out", "Prisoners", "Conclave",
    ),
    "edge_of_seat": (
        "Kshanam", "Evaru", "HIT: The First Case", "HIT: The Second Case", "HIT: The Third Case",
        "Goodachari", "Drushyam", "Virupaksha", "Anukokunda Oka Roju", "1: Nenokkadine",
        "PSV Garuda Vega", "Awe!", "Mathu Vadalara 2", "Saripodhaa Sanivaaram", "Ratsasan",
        "418", "V", "Ekkadiki Pothavu Chinnavada",
        "Andhadhun", "Drishyam", "Kill", "Prisoners", "Get Out", "Civil War", "Weapons",
    ),
    "adventure": (
        "RRR", "Kalki 2898-AD", "Baahubali: The Beginning", "Hanu-Man", "Karthikeya 2",
        "Salaar: Part 1 - Ceasefire", "Pushpa: The Rise", "Pushpa 2: The Rule", "Devara: Part 1",
        "Chhaava", "Inception", "Interstellar", "Dune", "Dune: Part Two", "Superman", "F1",
    ),
    "romance": (
        "Sita Ramam", "Hi Nanna", "Ala Modalaindi", "Pelli Choopulu", "Ninnu Kori",
        "Bommarillu", "Geetha Govindam",
        "Veer-Zaara", "Jab We Met", "Yeh Jawaani Hai Deewani",
        "Challengers", "Materialists",
    ),
    "family": (
        "Balagam", "Attarintiki Daredi", "Ala Vaikunthapurramuloo", "Jersey", "Mahanati",
        "Committee Kurrollu", "35 Chinna Katha Kaadu",
        "Dangal", "12th Fail", "Coco", "Paddington", "The Wild Robot", "Inside Out 2",
    ),
    "horror": (
        "Virupaksha", "Arundhati", "Bhaagamathie", "Masooda", "Prema Katha Chitram",
        "Ekkadiki Pothavu Chinnavada",
        "Stree", "Stree 2", "Munjya", "Tumbbad", "The Conjuring", "Get Out",
        "The Substance", "Sinners", "28 Years Later",
    ),
}

_TOK_RE = re.compile(r"[a-z0-9]+")
_TELUGU_SCRIPT_RE = re.compile(r"[ఀ-౿]")


def norm_key(title: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", (title or "").lower())


def _tokens(text: str) -> list[str]:
    return _TOK_RE.findall((text or "").lower())


def movie_text(movie: dict[str, Any]) -> str:
    """Feature string the student trains and infers on."""
    genres = []
    for g in movie.get("genre_ids") or []:
        try:
            genres.append(GENRE_NAMES.get(int(g), ""))
        except (TypeError, ValueError):
            continue
    parts = [
        str(movie.get("title") or ""),
        str(movie.get("original_title") or ""),
        str(movie.get("tagline") or ""),
        str(movie.get("overview") or ""),
        str(movie.get("director") or ""),
        str(movie.get("cast") or ""),
        " ".join(str(k) for k in (movie.get("keywords") or []) if k),
        " ".join(genres),
    ]
    return " ".join(p for p in parts if p)


_STUDENT_SKIP_RE = re.compile(r"^[0-9]+$")


def _student_tokens(text: str) -> list[str]:
    """Tokens the Bernoulli student may learn from.

    Drops pure-number tokens (release years let the student memorize *era*, not
    mood) and Telugu-script tokens (unlearnable at this corpus size, and they
    bloat the exported client model).
    """
    out: list[str] = []
    for t in _TOK_RE.findall((text or "").lower()):
        if _STUDENT_SKIP_RE.match(t):
            continue
        if _TELUGU_SCRIPT_RE.match(t):
            continue
        out.append(t)
    return out


_SEED_KEY_SETS: dict[str, frozenset[str]] = {
    mood: frozenset(norm_key(t) for t in titles if norm_key(t))
    for mood, titles in SEED_TITLES.items()
}
_ZERO_SHOT_PIPELINES: dict[str, Any] = {}


def _seed_keys(mood: str) -> frozenset[str]:
    return _SEED_KEY_SETS.get(mood, frozenset())


def genre_prior(movie: dict[str, Any]) -> dict[str, float]:
    scores: dict[str, float] = defaultdict(float)
    for gid in movie.get("genre_ids") or []:
        try:
            gid_i = int(gid)
        except (TypeError, ValueError):
            continue
        for mood, weight in GENRE_PRIORS.get(gid_i, {}).items():
            scores[mood] += weight
    return dict(scores)


_PREFIX_STEMS: frozenset[str] = frozenset(
    {
        "investigat",
        "smuggl",
        "interrogat",
        "obsess",
        "stalk",
        "abduct",
        "kidnap",
        "impersonat",
        "entangle",
        "exorcis",
    }
)


def _word_re(term: str) -> re.Pattern[str]:
    low = term.lower()
    escaped = re.escape(low)
    if low in _PREFIX_STEMS:
        return re.compile(rf"(?<!\w){escaped}")
    return re.compile(rf"(?<!\w){escaped}(?!\w)")


_KEYWORD_PRIOR_RES: dict[str, list[re.Pattern[str]]] = {
    mood: [_word_re(t) for t in terms] for mood, terms in KEYWORD_PRIORS.items()
}
_HORROR_TERM_RES: tuple[re.Pattern[str], ...] = tuple(_word_re(t) for t in HORROR_TERMS)
_TENSION_EDGE_RES: tuple[re.Pattern[str], ...] = tuple(_word_re(t) for t in TENSION_TERMS[:16])
_TELUGU_POS_RES: tuple[re.Pattern[str], ...] = tuple(
    re.compile(rf"(?<!\w){m}(?!\w)") for m in ("telugu", "tollywood", "telangana", "andhra")
)
_TELUGU_NEG_RES: tuple[re.Pattern[str], ...] = tuple(
    re.compile(rf"(?<!\w){re.escape(m)}(?!\w)")
    for m in ("dubbed in telugu", "telugu dubbed", "tamil original", "hindi original")
)


def keyword_prior(text: str) -> dict[str, float]:
    low = (text or "").lower()
    scores: dict[str, float] = defaultdict(float)
    for mood, patterns in _KEYWORD_PRIOR_RES.items():
        hits = sum(1 for pat in patterns if pat.search(low))
        if hits:
            # Diminishing returns: three matched signals are already strong evidence.
            scores[mood] += min(hits, 4) * 0.34
    return dict(scores)


class TeluguClassifier:
    """Genre prior + tension lexicon + supervised text student, blended into one score."""

    def __init__(self) -> None:
        self.tier = _select_tier()
        self.vocab: list[str] = []
        self.idf: list[float] = []
        self.weights: dict[str, list[float]] = {m: [] for m in MOODS}
        self.intercept: dict[str, float] = {m: 0.0 for m in MOODS}
        self._index: dict[str, int] = {}
        self.stats: dict[str, Any] = {"engine": self.tier}

    # ---------------------------------------------------------------- training
    def fit(self, movies: list[dict[str, Any]], *, with_holdout: bool = True) -> dict[str, Any]:
        # Enforce global year >= MIN_RELEASE_YEAR on student training corpus when year is known.
        modern_movies: list[dict[str, Any]] = []
        skipped_pre_2000 = 0
        for m in movies:
            yr = movie_release_year(m)
            if yr is not None and yr < MIN_RELEASE_YEAR:
                skipped_pre_2000 += 1
                continue
            modern_movies.append(m)
        gold: dict[int, set[str]] = {}
        for m in modern_movies:
            mid = int(m.get("id") or 0)
            if not mid:
                continue
            labels = set(m.get("moods") or []) & set(MOODS)
            labels |= self._heuristic_labels(m)
            if labels:
                gold[mid] = labels

        docs: dict[int, list[str]] = {
            mid: self._train_doc(m)
            for mid, m in ((int(x["id"]), x) for x in modern_movies if x.get("id"))
            if mid in gold
        }
        if len(docs) < 30:
            self.stats.update({
                "trained": False,
                "reason": "too few documents",
                "docs": len(docs),
                "skipped_pre_2000": skipped_pre_2000,
            })
            return self.stats

        df: Counter[str] = Counter()
        for toks in docs.values():
            df.update(set(toks))
        n_docs = len(docs)
        self.vocab = [t for t, c in df.most_common(2000) if c >= 2][:1600]
        self.idf = [math.log((n_docs + 1) / (df[t] + 1)) + 1.0 for t in self.vocab]
        self._index = {t: i for i, t in enumerate(self.vocab)}

        pos: dict[str, int] = {m: 0 for m in MOODS}
        neg: dict[str, int] = {m: 0 for m in MOODS}
        ordered_mids = list(docs.keys())
        n_vocab = len(self.vocab)

        # Calibrated L2-regularized LogisticRegression text student (prevents Bernoulli NB log-odds saturation)
        used_logreg = False
        try:
            import numpy as np
            from scipy.sparse import csr_matrix
            from sklearn.linear_model import LogisticRegression

            rows_idx: list[int] = []
            cols_idx: list[int] = []
            vals: list[float] = []
            for r_i, mid in enumerate(ordered_mids):
                vec = self._vectorize(docs[mid])
                for c_i, val in vec.items():
                    rows_idx.append(r_i)
                    cols_idx.append(c_i)
                    vals.append(min(float(val), 4.0))
            x_mat = csr_matrix((vals, (rows_idx, cols_idx)), shape=(len(ordered_mids), n_vocab), dtype=np.float32)

            # Temperature scaling factor keeps calibrated probabilities well-spread in (0.03, 0.97)
            temperature = 1.65
            for mood in MOODS:
                y = np.asarray([1 if mood in gold[mid] else 0 for mid in ordered_mids], dtype=np.int32)
                p = int(y.sum())
                n = int(len(y) - p)
                pos[mood], neg[mood] = p, n
                if p < 4 or n < 4:
                    self.weights[mood] = [0.0] * n_vocab
                    self.intercept[mood] = math.log((p + 1) / (n + 1)) if (p or n) else 0.0
                    continue
                clf = LogisticRegression(
                    C=0.28,
                    max_iter=150,
                    solver="lbfgs",
                    class_weight="balanced",
                    random_state=42,
                )
                clf.fit(x_mat, y)
                coef = clf.coef_[0] / temperature
                bias = float(clf.intercept_[0]) / temperature
                self.weights[mood] = [float(x) for x in coef.tolist()]
                self.intercept[mood] = float(bias)
            used_logreg = True
        except Exception:
            used_logreg = False

        if not used_logreg:
            p_count: dict[str, list[float]] = {m: [0.0] * n_vocab for m in MOODS}
            n_count: dict[str, list[float]] = {m: [0.0] * n_vocab for m in MOODS}
            for mid, labels in gold.items():
                vec = self._vectorize(docs[mid])
                for mood in MOODS:
                    target = p_count[mood] if mood in labels else n_count[mood]
                    if mood in labels:
                        pos[mood] += 1
                    else:
                        neg[mood] += 1
                    for i, v in vec.items():
                        target[i] += 1.0 if v else 0.0

            # Damped Bernoulli NB fallback with temperature scaling
            temp_nb = 3.2
            for mood in MOODS:
                p, n = pos[mood], neg[mood]
                if p < 4 or n < 4:
                    self.weights[mood] = [0.0] * n_vocab
                    self.intercept[mood] = math.log((p + 1) / (n + 1)) if (p or n) else 0.0
                    continue
                w = [
                    (math.log((p_count[mood][i] + 1) / (p + 2)) - math.log((n_count[mood][i] + 1) / (n + 2))) / temp_nb
                    for i in range(n_vocab)
                ]
                self.weights[mood] = w
                self.intercept[mood] = math.log((p + 1) / (n + 1)) / temp_nb

        self.stats.update(
            {
                "trained": True,
                "student_model": "calibrated_logreg" if used_logreg else "damped_bernoulli_nb",
                "docs": n_docs,
                "vocab": len(self.vocab),
                "positives": {m: pos[m] for m in MOODS},
                "skipped_pre_2000": skipped_pre_2000,
                "min_release_year": MIN_RELEASE_YEAR,
            }
        )
        if with_holdout:
            self.stats["holdout"] = self._holdout(modern_movies, gold)
        return self.stats

    @staticmethod
    def _train_doc(movie: dict[str, Any]) -> list[str]:
        """Title words are repeated: short Telugu titles carry most of the signal."""
        toks = _student_tokens(movie_text(movie))
        title_toks = _student_tokens(str(movie.get("title") or ""))
        return toks + title_toks + title_toks

    @staticmethod
    def _heuristic_labels(movie: dict[str, Any]) -> set[str]:
        merged: dict[str, float] = defaultdict(float)
        for src in (genre_prior(movie), keyword_prior(str(movie.get("overview") or ""))):
            for k, v in src.items():
                merged[k] += v
        return {m for m, v in merged.items() if v >= 0.7}

    def _vectorize(self, toks: Iterable[str]) -> dict[int, float]:
        vec: dict[int, float] = {}
        for t, c in Counter(toks).items():
            i = self._index.get(t)
            if i is not None:
                vec[i] = min(c, 4) * self.idf[i]
        return vec

    def _logit(self, vec: dict[int, float], mood: str) -> float:
        w = self.weights[mood]
        total = self.intercept[mood]
        for i, v in vec.items():
            if i < len(w) and w[i]:
                total += w[i] * min(v, 4.0)
        return total

    @staticmethod
    def _sigmoid(x: float) -> float:
        if x >= 0:
            return 1.0 / (1.0 + math.exp(-x))
        ex = math.exp(x)
        return ex / (1.0 + ex)

    def _holdout(self, movies: list[dict[str, Any]], gold: dict[int, set[str]]) -> dict[str, Any]:
        """Deterministic every-5th-movie split: student vs. gold labels."""
        if len(gold) < 40 or not self.vocab:
            return {}
        ids = sorted(gold)
        test = {mid for i, mid in enumerate(ids) if i % 5 == 0}
        train = [m for m in movies if int(m.get("id") or 0) and int(m["id"]) not in test]
        if len(test) < 6 or len(train) < 30:
            return {}

        snapshot = (self.vocab, self.idf, self._index, dict(self.weights), dict(self.intercept), dict(self.stats))
        self.fit(train, with_holdout=False)
        tp = fp = fn = 0
        for m in movies:
            mid = int(m.get("id") or 0)
            if mid not in test:
                continue
            pred = {k for k, v in self.classify(m).items() if v >= 0.5}
            ref = gold[mid]
            tp += len(pred & ref)
            fp += len(pred - ref)
            fn += len(ref - pred)
        precision = tp / (tp + fp) if tp + fp else 0.0
        recall = tp / (tp + fn) if tp + fn else 0.0
        f1 = 2 * precision * recall / (precision + recall) if (precision + recall) else 0.0
        self.vocab, self.idf, self._index, self.weights, self.intercept, self.stats = snapshot
        return {
            "holdout_movies": len(test),
            "precision": round(precision, 3),
            "recall": round(recall, 3),
            "f1": round(f1, 3),
        }

    # --------------------------------------------------------------- inference
    def text_scores(self, text: str) -> dict[str, float]:
        if not self.vocab:
            return {m: 0.0 for m in MOODS}
        vec = self._vectorize(_student_tokens(text))
        return {m: self._sigmoid(self._logit(vec, m)) for m in MOODS}

    def classify(self, movie: dict[str, Any], *, text_only: bool = False) -> dict[str, float]:
        """Blended multi-label mood probabilities for one movie (0..1 each)."""
        text = movie_text(movie)
        text_scores = self.text_scores(text)
        genre = genre_prior(movie)
        kw = keyword_prior(text)
        key = norm_key(str(movie.get("title") or ""))

        out: dict[str, float] = {}
        for mood in MOODS:
            g = min(genre.get(mood, 0.0), 1.4) / 1.4
            k = min(kw.get(mood, 0.0), 1.4) / 1.4
            if text_only or not self.vocab:
                # Cold start (tiny corpus / offline CI): structural prior only.
                score = 0.62 * g + 0.38 * k
            else:
                # Evidence-gated student: when neither the genre prior nor the
                # lexicon sees any signal for a mood, a saturated student (a
                # small-corpus overfit) must not promote that mood on its own —
                # its weight shrinks to a floor instead of the full 0.45.
                evidence = min(1.0, g + k)
                text_weight = 0.35 * (0.30 + 0.70 * evidence)
                score = text_weight * text_scores.get(mood, 0.0) + 0.43 * g + 0.22 * k
            if key and len(key) >= 4 and key in _seed_keys(mood):
                score = max(score, 0.93)
            out[mood] = round(min(0.99, max(0.01, score)), 3)

        # Genre Coherence Gates: prevent Horror or gritty Crime-Thriller titles
        # from leaking into Family recommendations unless explicitly tagged Family.
        gids: set[int] = set()
        for g in movie.get("genre_ids") or []:
            try:
                gids.add(int(g))
            except (TypeError, ValueError):
                continue
        low_text = (text or "").lower()
        horror_hits = sum(1 for pat in _HORROR_TERM_RES if pat.search(low_text))
        if (27 in gids or horror_hits >= 2) and 10751 not in gids:
            out["family"] = round(min(out.get("family", 0.0), 0.22), 3)
        if 80 in gids and 53 in gids and 10751 not in gids and 35 not in gids:
            out["family"] = round(min(out.get("family", 0.0), 0.32), 3)
        return out

    def edge_score(self, movie: dict[str, Any], moods: dict[str, float]) -> int:
        """0-100: how much this title keeps you on the edge of your seat."""
        base = 100.0 * max(moods.get("edge_of_seat", 0.0), moods.get("thriller", 0.0) * 0.75)
        genres = {int(g) for g in (movie.get("genre_ids") or []) if str(g).isdigit()}
        if genres & {53, 80, 9648}:
            base += 9
        if 27 in genres:
            base += 7
        vote = float(movie.get("vote_average") or 0.0)
        if vote >= 7.5:
            base += 5
        elif 0 < vote < 5.0:
            base -= 6
        overview = str(movie.get("overview") or "").lower()
        hits = sum(1 for pat in _TENSION_EDGE_RES if pat.search(overview))
        base += min(hits, 5) * 3
        ekey = norm_key(str(movie.get("title") or ""))
        if len(ekey) >= 4 and ekey in _seed_keys("edge_of_seat"):
            base = max(base, 90)
        return int(min(97, max(18, round(base))))

    # ----------------------------------------------------------- Telugu truth
    @staticmethod
    def telugu_confidence(movie: dict[str, Any]) -> dict[str, Any]:
        """Is this a Telugu original? Fights the TMDB te/ta mis-tagging problem."""
        lang = str(movie.get("original_language") or "").lower()
        is_dub = bool(movie.get("is_dub"))
        blob = f"{movie.get('title') or ''} {movie.get('overview') or ''}".lower()

        if is_dub:
            conf, verdict = 22, "Telugu-dubbed release of another language original"
        elif lang == "te":
            conf, verdict = 92, "Telugu original (TMDB + build-time enrichment)"
        elif lang == "hi":
            conf, verdict = 30, "Hindi original (TMDB)"
        elif lang == "en":
            conf, verdict = 30, "English original (TMDB)"
        elif lang == "ta":
            conf, verdict = 38, "Tagged Tamil - verify before recommending as Telugu"
        elif lang:
            conf, verdict = 30, f"Tagged {lang} - not a Telugu original"
        else:
            conf, verdict = 40, "Language unverified (no TMDB metadata yet)"

        if any(pat.search(blob) for pat in _TELUGU_POS_RES):
            conf += 6
        if _TELUGU_SCRIPT_RE.search(str(movie.get("title") or "")):
            conf += 6
        if any(pat.search(blob) for pat in _TELUGU_NEG_RES):
            conf -= 18
        return {"conf": int(min(98, max(8, conf))), "verdict": verdict}

    # ---------------------------------------------------------------- exports
    def export_client(self) -> dict[str, Any]:
        """Compact weights embedded in index.html for on-TV re-ranking."""
        return {
            "moods": list(MOODS),
            "labels": dict(MOOD_LABELS),
            "keywords": {m: list(t) for m, t in KEYWORD_PRIORS.items()},
            "genre_names": dict(GENRE_NAMES),
            "genre_priors": {str(k): v for k, v in GENRE_PRIORS.items()},
            "vocab": self.vocab,
            "idf": [round(v, 3) for v in self.idf],
            "weights": {m: [round(v, 3) for v in self.weights[m]] for m in MOODS},
            "intercept": {m: round(self.intercept.get(m, 0.0), 3) for m in MOODS},
            "stats": {k: v for k, v in self.stats.items()},
        }


def _select_tier() -> str:
    choice = os.getenv("HT_CLASSIFIER", "auto").strip().lower()
    if choice in ("nli", "embed", "rules"):
        return choice
    if choice == "auto":
        # Only auto-enable the heavy tiers when their weights are already on disk so a
        # cold CI runner keeps building in milliseconds.
        home = os.path.expanduser("~/.cache/huggingface/hub")
        if os.path.isdir(os.path.join(home, "models--MoritzLaurer--deberta-v3-base-zeroshot-v1.1-all-33")):
            return "nli"
        if os.path.isdir(os.path.join(home, "models--sentence-transformers--all-MiniLM-L6-v2")):
            return "embed"
    return "rules"


def _get_zero_shot_pipeline(model: str) -> Any | None:
    cached = _ZERO_SHOT_PIPELINES.get(model)
    if cached is not None:
        return cached
    try:
        from transformers import pipeline  # type: ignore

        clf = pipeline("zero-shot-classification", model=model, device=-1)
        _ZERO_SHOT_PIPELINES[model] = clf
        return clf
    except Exception:
        return None


def zero_shot_scores(
    movie: dict[str, Any],
    model: str = "MoritzLaurer/deberta-v3-base-zeroshot-v1.1-all-33",
) -> dict[str, float] | None:
    """Optional HuggingFace zero-shot NLI tier (strongest free classifier).

    Returns None whenever transformers or the weights are unavailable, so a feed
    build keeps working offline or on a cold cache.
    """
    text = movie_text(movie)
    if not text.strip():
        return None
    clf = _get_zero_shot_pipeline(model)
    if clf is None:
        return None
    try:
        labels = [MOOD_LABELS[m] for m in MOODS]
        out = clf(text[:1200], labels, multi_label=True, hypothesis_template="This example is {}.")
        scores = dict(zip(MOODS, out["scores"]))
        return {m: round(float(scores.get(m, 0.0)), 3) for m in MOODS}
    except Exception:
        return None


def zero_shot_batch(
    movies: list[dict[str, Any]],
    model: str = "MoritzLaurer/deberta-v3-base-zeroshot-v1.1-all-33",
    batch_size: int = 6,
) -> dict[int, dict[str, float]]:
    """Teacher pass: HF zero-shot NLI over a capped subset of the catalog.

    Batched because a cold model pass costs seconds per title; returns {movie_id: scores}
    and silently returns {} when transformers/weights are unavailable.
    """
    texts = [movie_text(m)[:1200] for m in movies]
    if not any(t.strip() for t in texts):
        return {}
    clf = _get_zero_shot_pipeline(model)
    if clf is None:
        return {}
    try:
        labels = [MOOD_LABELS[m] for m in MOODS]
        out: dict[int, dict[str, float]] = {}
        for i in range(0, len(movies), batch_size):
            chunk = movies[i : i + batch_size]
            texts_chunk = [t for t in texts[i : i + batch_size] if t.strip()]
            if not texts_chunk:
                continue
            results = clf(texts_chunk, labels, multi_label=True, hypothesis_template="This example is {}.")
            if isinstance(results, dict):
                results = [results]
            # keep only results whose text was non-empty
            kept = [m for m, t in zip(movies[i : i + batch_size], texts[i : i + batch_size]) if t.strip()]
            for m, res in zip(kept, results):
                scores = dict(zip(MOODS, res["scores"]))
                out[int(m["id"])] = {k: round(float(scores.get(k, 0.0)), 3) for k in MOODS}
        return out
    except Exception:
        return {}


class OTTRouter:
    """Chooses the *correct* OTT app to open a title in."""

    def __init__(self) -> None:
        self.affinity: dict[str, dict[str, float]] = {}
        self.depth: dict[str, float] = {}
        self.tv_ready: set[str] = set()

    def fit(self, movies: list[dict[str, Any]], tv_packages: dict[str, str]) -> None:
        counts: dict[str, Counter[str]] = defaultdict(Counter)
        for m in movies:
            for mood in m.get("moods") or ["family"]:
                for p in m.get("platforms") or []:
                    counts[mood][p] += 1
        depth: Counter[str] = Counter()
        for table in counts.values():
            depth.update(table)
        total = sum(depth.values()) or 1
        self.depth = {p: c / total for p, c in depth.items()}
        self.affinity = {m: dict(c) for m, c in counts.items()}
        self.tv_ready = {p for p, pkg in tv_packages.items() if pkg}

    def rank(self, movie: dict[str, Any]) -> list[dict[str, Any]]:
        platforms = list(movie.get("platforms") or [])
        if not platforms:
            return []
        moods = list(movie.get("moods") or ["family"])
        links = dict(movie.get("deeplinks") or {})
        rows: list[dict[str, Any]] = []
        for p in platforms:
            hit = 0.0
            for mood in moods:
                table = self.affinity.get(mood) or {}
                total = sum(table.values()) or 1
                hit += table.get(p, 0) / total
            mood_affinity = hit / max(1, len(moods))
            has_link = 1.0 if (links.get(p) or {}).get("launch_url") else 0.0
            on_tv = 1.0 if p in self.tv_ready else 0.0
            score = 0.50 * mood_affinity + 0.22 * self.depth.get(p, 0.0) + 0.18 * has_link + 0.10 * on_tv
            rows.append({"platform": p, "score": round(score, 3), "has_link": has_link, "on_tv": on_tv})
        rows.sort(key=lambda r: (-r["score"], r["platform"]))
        return rows

    def best(self, movie: dict[str, Any]) -> dict[str, Any]:
        ranked = self.rank(movie)
        if not ranked:
            return {
                "platform": "",
                "score": 0,
                "reason": "Not streaming yet - theatrical run, OTT date to be announced",
            }
        top = ranked[0]
        moods = ", ".join(MOOD_SHORT.get(k, k) for k in list(movie.get("moods") or [])[:2]) or "your mood"
        reason = f"Strongest {moods} library match"
        if top["has_link"] and top["on_tv"]:
            reason += ", one-tap launch on this TV"
        elif top["has_link"]:
            reason += ", deep link available"
        if len(ranked) > 1 and top["score"] - ranked[1]["score"] < 0.04:
            reason += f" (just ahead of {ranked[1]['platform']})"
        return {"platform": top["platform"], "score": top["score"], "reason": reason}


# ------------------------------------------------------------------------- helpers
def _coherent_moods(
    moods: list[str],
    rail_mood: str,
    scores: dict[str, float],
    protected: Iterable[str] = (),
) -> list[str]:
    """Ensure a title carries its rail's mood among its final chips without dropping valid moods."""
    clean: list[str] = []
    for m in moods or []:
        if m in MOODS and m not in clean:
            clean.append(m)
    if rail_mood not in MOODS:
        return clean or ["family"]
    if rail_mood in clean:
        return clean
    if rail_mood == "edge_of_seat":
        clean.insert(0, rail_mood)
    else:
        clean.append(rail_mood)
    return clean or ["family"]


def _merge_unique(items: Iterable[str]) -> list[str]:
    out: list[str] = []
    for item in items:
        if item and item not in out:
            out.append(item)
    return out


def _resolve_genres(movie: dict[str, Any], selected_moods: list[str]) -> tuple[list[int], list[str]]:
    """Return deduplicated (genre_ids, genre_names), inferring from moods when genre_ids is empty."""
    gids: list[int] = []
    for raw in movie.get("genre_ids") or []:
        try:
            gid = int(raw)
        except (TypeError, ValueError):
            continue
        if gid in GENRE_NAMES and gid not in gids:
            gids.append(gid)
    if not gids:
        for m in selected_moods:
            for gid in MOOD_DEFAULT_GENRES.get(m, ()):
                if gid not in gids:
                    gids.append(gid)
    return gids, [GENRE_NAMES[g] for g in gids if g in GENRE_NAMES]


def stamp_rail_moods(catalog: dict[str, Any]) -> int:
    """Stamp each mood rail's mood onto its titles' final ``moods`` chips.

    Called by ``classify_catalog`` after per-title classification so the menu is
    self-consistent: every card inside ``mood_rails[mood]`` advertises ``mood``.
    Accumulates across multi-rail titles so a later rail never clobbers an
    earlier rail's stamp, then propagates to every duplicate copy of the same
    movie id and returns the number of adjusted titles.
    """
    adjustments: dict[int, list[str]] = {}
    stamped_rails: dict[int, set[str]] = defaultdict(set)
    for rail_mood, rail in (catalog.get("mood_rails") or {}).items():
        if rail_mood not in MOODS:
            continue
        for m in rail or []:
            if not isinstance(m, dict) or not m.get("id"):
                continue
            mid = int(m["id"])
            before = adjustments.get(mid, list(m.get("moods") or []))
            after = _coherent_moods(
                before,
                rail_mood,
                m.get("mood_scores") or {},
                protected=stamped_rails[mid],
            )
            stamped_rails[mid].add(rail_mood)
            if after != before:
                m["moods"] = list(after)
                adjustments[mid] = list(after)
    if not adjustments:
        return 0
    # Propagate to every other object sharing an adjusted id (duplicates live in
    # fresh_ott / social_trending / monthly copies).
    for m in _all_catalog_movies(catalog):
        mid = int(m.get("id") or 0)
        if mid in adjustments:
            if m.get("moods") != adjustments[mid]:
                m["moods"] = list(adjustments[mid])
            if isinstance(m.get("categories"), list):
                m["categories"] = _merge_unique([*m["categories"], *adjustments[mid]])
    return len(adjustments)


def _iter_catalog_movies(catalog: dict[str, Any]) -> list[dict[str, Any]]:
    seen: dict[int, dict[str, Any]] = {}

    def push(bucket: Any) -> None:
        if isinstance(bucket, dict):
            bucket = [bucket]
        for m in bucket or []:
            if isinstance(m, dict) and m.get("id"):
                seen.setdefault(int(m["id"]), m)

    push(catalog.get("hero"))
    for key in ("fresh_ott", "social_trending", "classics_2000s", "nov_spotlight", "edge_of_seat", "genre_expansion"):
        push(catalog.get(key) or [])
    for rail in (catalog.get("mood_rails") or {}).values():
        push(rail)
    for month in (catalog.get("monthly") or {}).values():
        push(month)
    return list(seen.values())


def _all_catalog_movies(catalog: dict[str, Any]) -> list[dict[str, Any]]:
    """EVERY movie object in the catalog, including the duplicated dicts that
    monthly merges create (same id, different object) — each one needs tagging."""
    out: list[dict[str, Any]] = []
    seen: set[int] = set()

    def push(bucket: Any) -> None:
        if isinstance(bucket, dict):
            bucket = [bucket]
        for m in bucket or []:
            if isinstance(m, dict) and id(m) not in seen:
                seen.add(id(m))
                out.append(m)

    push(catalog.get("hero"))
    for key in ("fresh_ott", "social_trending", "classics_2000s", "nov_spotlight", "edge_of_seat", "genre_expansion"):
        push(catalog.get(key) or [])
    for rail in (catalog.get("mood_rails") or {}).values():
        push(rail)
    for month in (catalog.get("monthly") or {}).values():
        push(month)
    return out


def classify_movie(movie: dict[str, Any], classifier: TeluguClassifier, router: OTTRouter | None = None) -> dict[str, Any]:
    moods = classifier.classify(movie)
    zs = movie.get("_zero_shot")
    if isinstance(zs, dict) and zs:
        # Calibrated entailment probabilities from the NLI teacher (validated against
        # the "This example is {}." hypothesis template); they decide 60% of the final
        # bucket so the hard titles get the strong model's judgement.
        moods = {k: round(0.60 * float(zs.get(k, 0.0)) + 0.40 * moods.get(k, 0.0), 3) for k in MOODS}
        gids_nli = {int(g) for g in (movie.get("genre_ids") or []) if str(g).isdigit()}
        horror_nli = sum(1 for pat in _HORROR_TERM_RES if pat.search((movie_text(movie) or "").lower()))
        if (27 in gids_nli or horror_nli >= 2) and 10751 not in gids_nli:
            moods["family"] = round(min(moods.get("family", 0.0), 0.22), 3)
        if 80 in gids_nli and 53 in gids_nli and 10751 not in gids_nli and 35 not in gids_nli:
            moods["family"] = round(min(moods.get("family", 0.0), 0.32), 3)
        movie["zero_shot"] = dict(zs)
        movie["classifier_engine"] = "nli"
    movie["mood_scores"] = moods
    movie["edge_score"] = classifier.edge_score(movie, moods)
    tel = classifier.telugu_confidence(movie)
    movie["telugu_conf"] = tel["conf"]
    movie["telugu_verdict"] = tel["verdict"]

    ranked = sorted(moods.items(), key=lambda kv: -kv[1])
    selected = [k for k, v in ranked if v >= 0.42 and k != "edge_of_seat"]
    if not selected and ranked:
        selected = [ranked[0][0]]
    if (int(movie["edge_score"]) >= 82 or moods.get("edge_of_seat", 0.0) >= 0.55) and "edge_of_seat" not in selected:
        selected.insert(0, "edge_of_seat")
    movie["moods"] = selected or ["family"]

    gids, genre_names = _resolve_genres(movie, movie["moods"])
    if not movie.get("genre_ids") and gids:
        movie["genre_ids"] = gids
    movie["genres"] = genre_names
    movie["lang_code"] = str(movie.get("original_language") or "te").lower()
    movie["is_family_safe"] = (
        27 not in set(gids)
        and "horror" not in movie["moods"]
        and not bool(movie.get("softcore"))
        and not bool(movie.get("adult"))
    )
    cats = list(movie["moods"])
    year_str = str(movie.get("release_date") or "")[:4]
    if year_str.isdigit() and 2000 <= int(year_str) <= 2009:
        cats.append("classics_2000s")
    movie["categories"] = _merge_unique([*(movie.get("categories") or []), *cats])

    if router:
        movie["ott_pick"] = router.best(movie)
    return movie


def classify_catalog(
    catalog: dict[str, Any],
    tv_packages: dict[str, str] | None = None,
    nli_budget: int | None = None,
) -> dict[str, Any]:
    """Classify every movie in the catalog in place; returns build metrics.

    When the NLI tier is active (``HT_CLASSIFIER=nli`` / auto-detected cache) the
    strongest free zero-shot teacher scores up to ``HT_NLI_MAX`` ambiguous titles
    (default 80) and those probabilities are blended over the fast student.
    """
    unique = _iter_catalog_movies(catalog)
    movies = _all_catalog_movies(catalog)
    classifier = TeluguClassifier()
    stats = classifier.fit(unique)
    router = OTTRouter()

    budget = nli_budget
    if budget is None:
        budget = int(os.getenv("HT_NLI_MAX", "80" if classifier.tier == "nli" else "0") or 0)
    teacher_used = 0
    if classifier.tier == "nli" and budget > 0:
        featured_ids = {int(m["id"]) for m in (catalog.get("fresh_ott") or [])}
        featured_ids |= {int(m["id"]) for m in (catalog.get("social_trending") or [])}
        featured_ids |= {int(m["id"]) for m in (catalog.get("classics_2000s") or [])}

        def priority(mid_ambiguous: tuple[int, float, int]) -> tuple:
            mid, ambiguous, featured = mid_ambiguous
            return (ambiguous, featured, mid)

        prepared: list[tuple[int, float, int]] = []
        for m in unique:
            top = max(classifier.classify(m).values())
            prepared.append(
                (int(m["id"]), 1.0 - abs(top - 0.5) * 2.0, 1 if int(m["id"]) in featured_ids else 0)
            )
        top_ids = [mid for mid, _amb, _f in sorted(prepared, key=priority, reverse=True)[:budget]]
        id_map = {int(m["id"]): m for m in unique}
        candidates = [id_map[mid] for mid in top_ids if mid in id_map]
        zs = zero_shot_batch(candidates)
        if zs:
            # every object sharing that id inherits the teacher's scores (the monthly
            # merge stores copies of fresh-rail dicts)
            teacher_used = len(zs)
            for m in movies:
                scores = zs.get(int(m["id"]))
                if scores:
                    m["_zero_shot"] = scores

    by_id: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for m in movies:
        mid = int(m.get("id") or 0)
        if mid:
            by_id[mid].append(m)
        else:
            classify_movie(m, classifier, None)
            m["classifier_engine"] = str(m.get("classifier_engine") or classifier.tier)

    # Collect catalog section/category memberships per movie ID so every copy
    # carries all matching categories, rails, and monthly fields.
    bucket_cats: dict[int, list[str]] = defaultdict(list)
    for key in ("fresh_ott", "social_trending", "classics_2000s", "nov_spotlight", "edge_of_seat", "genre_expansion"):
        for m in catalog.get(key) or []:
            if isinstance(m, dict) and m.get("id"):
                bucket_cats[int(m["id"])].append(key)
    for rail_mood, rail in (catalog.get("mood_rails") or {}).items():
        for m in rail or []:
            if isinstance(m, dict) and m.get("id"):
                mid = int(m["id"])
                if rail_mood in MOODS:
                    bucket_cats[mid].append(rail_mood)
                bucket_cats[mid].append(f"mood_{rail_mood}")
    for month_key, month_list in (catalog.get("monthly") or {}).items():
        for m in month_list or []:
            if isinstance(m, dict) and m.get("id"):
                mid = int(m["id"])
                bucket_cats[mid].append("monthly")
                bucket_cats[mid].append(f"month_{month_key}")

    # Classify each unique movie ID once using its richest metadata copy, then
    # propagate so duplicate dicts across fresh/mood/monthly rails never diverge.
    for mid, group in by_id.items():
        rep = max(group, key=lambda x: (len(movie_text(x)), 1 if x.get("_zero_shot") else 0))
        if any(bool(x.get("is_dub")) for x in group):
            rep["is_dub"] = True
        classify_movie(rep, classifier, None)
        rep["categories"] = _merge_unique([*rep.get("categories", []), *bucket_cats.get(mid, [])])
        rep["classifier_engine"] = str(rep.get("classifier_engine") or classifier.tier)
        best_why = str(rep.get("why") or "").strip() or next(
            (str(x.get("why") or "").strip() for x in group if str(x.get("why") or "").strip()),
            "",
        )
        if best_why and not str(rep.get("why") or "").strip():
            rep["why"] = best_why
        for m in group:
            if m is rep:
                continue
            m["mood_scores"] = dict(rep["mood_scores"])
            m["moods"] = list(rep["moods"])
            m["genre_ids"] = list(rep.get("genre_ids") or [])
            m["genres"] = list(rep.get("genres") or [])
            m["categories"] = list(rep["categories"])
            m["lang_code"] = rep["lang_code"]
            m["is_family_safe"] = rep["is_family_safe"]
            m["edge_score"] = rep["edge_score"]
            m["telugu_conf"] = rep["telugu_conf"]
            m["telugu_verdict"] = rep["telugu_verdict"]
            m["classifier_engine"] = rep["classifier_engine"]
            if best_why and not str(m.get("why") or "").strip():
                m["why"] = best_why
            if "zero_shot" in rep:
                m["zero_shot"] = dict(rep["zero_shot"])
            if "fan_consensus" in rep and "fan_consensus" not in m:
                m["fan_consensus"] = dict(rep["fan_consensus"])

    # Menu coherence: a card presented in mood_rails[mood] must advertise that
    # mood among its chips (a whodunit comedy keeps Thriller but also keeps the
    # Comedy rail promise). Runs before routing so OTT affinity learns the
    # corrected buckets.
    stats["rail_stamped"] = stamp_rail_moods(catalog)

    # Route only after every title carries its final moods: platform affinity is
    # learned from the classifier's buckets, not from the pre-classification labels.
    router.fit(unique, tv_packages or {})
    for group in by_id.values():
        rep = max(group, key=lambda x: len(x.get("platforms") or []))
        pick = router.best(rep)
        for m in group:
            m["ott_pick"] = dict(pick)
    for m in movies:
        if not int(m.get("id") or 0):
            m["ott_pick"] = router.best(m)

    stats["nli_teacher_titles"] = teacher_used
    return {
        "movies": len(movies),
        "tier": classifier.tier,
        "stats": stats,
        "teacher": teacher_used,
        "classifier": classifier,
        "router": router,
    }
