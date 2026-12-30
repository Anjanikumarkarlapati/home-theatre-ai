from __future__ import annotations

import json
import re
from pathlib import Path

import yaml

REPO_ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS_DIR = REPO_ROOT / ".github" / "workflows"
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


def test_all_checkout_steps_disable_persist_credentials():
    missing: list[str] = []
    for wf in sorted(WORKFLOWS_DIR.glob("*.yml")):
        doc = yaml.safe_load(wf.read_text(encoding="utf-8"))
        jobs = (doc or {}).get("jobs") or {}
        for job_name, job in jobs.items():
            for idx, step in enumerate((job or {}).get("steps") or [], 1):
                uses = str(step.get("uses") or "").strip()
                if uses.startswith("actions/checkout@"):
                    with_cfg = step.get("with") or {}
                    if with_cfg.get("persist-credentials") is not False:
                        missing.append(f"{wf.name}:{job_name}:step#{idx}")
    assert not missing, "actions/checkout missing persist-credentials: false:\n" + "\n".join(missing)


def test_ci_runs_security_suites_and_kustomize_on_every_pr():
    ci_path = WORKFLOWS_DIR / "ci.yml"
    ci_text = ci_path.read_text(encoding="utf-8")
    doc = yaml.safe_load(ci_text)
    # PyYAML parses top-level `on:` as boolean True in YAML 1.1
    triggers = doc.get("on") if "on" in doc else doc.get(True)
    assert isinstance(triggers, dict)
    assert "pull_request" in triggers
    assert triggers["pull_request"] is None, "pull_request trigger in ci.yml must not filter by paths"
    for required in (
        "tests/test_workflow_sha_pins.py",
        "tests/test_supreme_security_cors_jwt.py",
        "tests/test_security_invariants.py",
        "tests/test_nlp_router.py",
        "kubectl kustomize k8s",
        "kubectl kustomize k8s/microservices",
    ):
        assert required in ci_text, f"ci.yml missing required security/infra gate: {required}"


def test_infra_security_invariants_dockerignore_vercel_nginx_and_k8s():
    dockerignore = (REPO_ROOT / ".dockerignore").read_text(encoding="utf-8")
    for pattern in ("**/.env", "**/.env.*", "!**/.env.example", "*.apk", "debug.log", ".hallmark", ".superpowers", "index.html", "working.md"):
        assert pattern in dockerignore, f".dockerignore missing {pattern}"

    root_vercel = (REPO_ROOT / "vercel.json").read_text(encoding="utf-8")
    web_vercel = (REPO_ROOT / "web" / "vercel.json").read_text(encoding="utf-8")
    assert root_vercel == web_vercel, "vercel.json and web/vercel.json must stay identical"
    parsed_vercel = json.loads(root_vercel)
    root_headers = {h["key"]: h["value"] for h in parsed_vercel["headers"][0]["headers"]}
    assert "https://home-theatre-ai.vercel.app" in root_headers["Content-Security-Policy"]

    for nginx_rel in ("docker/nginx.conf", "docker/nginx-microservices.conf"):
        conf = (REPO_ROOT / nginx_rel).read_text(encoding="utf-8")
        assert 'proxy_set_header X-Vercel-Forwarded-For "";' in conf, nginx_rel
        assert "map $http_x_forwarded_proto $forwarded_proto" in conf, nginx_rel
        assert "proxy_buffering off;" in conf and "proxy_cache off;" in conf, nginx_rel
        assert "/api/nlp/nlg" in conf, nginx_rel
        assert "https://home-theatre-ai.vercel.app" in conf, nginx_rel
        assert "gzip_comp_level 6;" in conf and "gzip_static on;" in conf, nginx_rel

    for ingress_rel in ("k8s/ingress.yaml", "k8s/microservices/ingress.yaml"):
        ing = yaml.safe_load((REPO_ROOT / ingress_rel).read_text(encoding="utf-8"))
        annotations = ing["metadata"]["annotations"]
        assert "nginx.ingress.kubernetes.io/configuration-snippet" not in annotations, ingress_rel
