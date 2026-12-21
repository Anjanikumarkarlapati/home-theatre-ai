"""Tests verifying Strangler-Fig deprecation docs, README canonical frontend, and runbooks."""

from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def test_canonical_frontend_docs_and_runbook_exist() -> None:
    dep = (ROOT / "frontend" / "DEPRECATED.md").read_text("utf-8")
    readme = (ROOT / "README.md").read_text("utf-8")
    runbook = (ROOT / "docs" / "KEYSTORE_ROTATION_RUNBOOK.md").read_text("utf-8")
    ci_wf = (ROOT / ".github" / "workflows" / "backend-ci-deploy.yml").read_text("utf-8")

    assert "web/" in dep
    assert "frontend/DEPRECATED.md" in readme
    assert "ANDROID_TV_KEYSTORE_B64" in runbook
    assert "https://" in ci_wf
