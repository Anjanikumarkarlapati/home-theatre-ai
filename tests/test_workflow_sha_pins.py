from __future__ import annotations

import json
import re
from pathlib import Path

import yaml

WORKFLOWS_DIR = Path(__file__).resolve().parents[1] / ".github" / "workflows"
SHA_REF_RE = re.compile(r"^[0-9a-f]{40}$")


def test_all_external_workflow_actions_are_sha_pinned():
    files = sorted(WORKFLOWS_DIR.glob("*.yml"))
    assert files, "No workflow files found"
    unpinned: list[str] = []
    for wf in files:
        doc = yaml.safe_load(wf.read_text(encoding="utf-8"))
        jobs = (doc or {}).get("jobs") or {}
        for job_name, job in jobs.items():
            for step in (job or {}).get("steps") or []:
                uses = str(step.get("uses") or "").strip()
                if not uses or uses.startswith("./") or uses.startswith("docker://"):
                    continue
                if "@" not in uses:
                    unpinned.append(f"{wf.name}:{job_name} -> {uses}")
                    continue
                ref = uses.split("@", 1)[1].strip()
                if not SHA_REF_RE.match(ref):
                    unpinned.append(f"{wf.name}:{job_name} -> {uses}")
    assert not unpinned, "Unpinned GitHub Actions found:\n" + "\n".join(unpinned)
