"""RecSys feedback loop, watchlist exclusion & champion-guard tests (Task 5 — TDD RED->GREEN)."""

from __future__ import annotations

import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.recsys_runtime import persist_precomputed_surface
from backend.routers.events import _mirror_event_to_state
from backend.schemas import EventIn
from recsys_models._features import build_user_state
from recsys_models.offline_eval import evaluate_and_select_champion


def test_event_in_accepts_occurred_at_and_movie_open() -> None:
    ts = "2025-11-10T12:30:00Z"
    ev = EventIn(
        event_type="movie_open",
        tmdb_id=101,
        client_event_id="ev-open-1",
        occurred_at=ts,
    )
    assert ev.event_type == "movie_open"
    assert ev.created_at == datetime(2025, 11, 10, 12, 30, 0, tzinfo=timezone.utc)


def test_mirror_rate_zero_deletes_rating_and_dismiss_targets_ignored() -> None:
    executed: list[tuple[str, tuple | None]] = []

    class _Cur:
        def execute(self, sql: str, params=None):
            executed.append((sql, params))

    cur = _Cur()
    _mirror_event_to_state(
        cur,
        EventIn(event_type="rate", tmdb_id=55, value=0, client_event_id="ev-rate-clear"),
        "primary",
    )
    assert any("DELETE FROM public.profile_ratings" in sql for sql, _ in executed)

    executed.clear()
    _mirror_event_to_state(
        cur,
        EventIn(event_type="dismiss", tmdb_id=77, client_event_id="ev-dismiss"),
        "primary",
    )
    assert any(params and "ignored" in params for _sql, params in executed)


def test_build_user_state_excludes_watchlist_liked_and_rated_from_discovery() -> None:
    state = build_user_state(
        [
            {"event_type": "watchlist_add", "tmdb_id": 10, "ts": "2025-01-01T00:00:00Z"},
            {"event_type": "like", "tmdb_id": 11, "ts": "2025-01-02T00:00:00Z"},
            {"event_type": "rate", "tmdb_id": 12, "value": 4, "ts": "2025-01-03T00:00:00Z"},
            {"event_type": "rate", "tmdb_id": 13, "value": 3, "ts": "2025-01-04T00:00:00Z"},
        ]
    )
    assert 10 in state["watchlist_ids"]
    assert 10 in state["excluded_ids"]
    assert 11 in state["excluded_ids"]
    assert 12 in state["excluded_ids"]
    assert 13 in state["excluded_ids"]
    # Positive signal retained for taste learning
    assert 10 in state["pos_ids"]


def test_select_champion_holds_when_champion_metrics_missing() -> None:
    decision = evaluate_and_select_champion(
        metrics_by_version={
            "stage0-v1": {"impressions": 200, "ctr": 0.05, "ndcg_at_10": 0.30}
        },
        current_champion="recsys-v2-multi",
        min_impressions=50,
    )
    assert decision["action"] == "keep"
    assert decision["selected_champion"] == "recsys-v2-multi"


def test_persist_precomputed_surface_deletes_only_matching_surface_and_stores_rank() -> None:
    executed: list[tuple[str, tuple | None]] = []

    class _Cur:
        def execute(self, sql: str, params=None):
            executed.append((sql, params))

    persist_precomputed_surface(
        _Cur(),
        "prof_1",
        [{"tmdb_id": 10, "title": "A", "score": 0.7}, {"tmdb_id": 20, "title": "B", "score": 0.9}],
        "recsys-v2-multi",
        surface="because_you_watched",
        replace_existing=True,
    )
    del_queries = [(sql, p) for sql, p in executed if "DELETE FROM public.profile_recommendations" in sql]
    assert del_queries
    assert "surface = %s" in del_queries[0][0]
    assert del_queries[0][1] == ("prof_1", "because_you_watched")
    insert_queries = [sql for sql, _ in executed if "INSERT INTO public.profile_recommendations" in sql]
    assert any("rank" in sql for sql in insert_queries)
