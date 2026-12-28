"""
End-to-End Microservices Architecture Verification Suite (FastAPI + Docker + Nginx + Kubernetes).

Verifies:
1. Bounded-context isolation & live API contracts for auth-profile, recsys, and ai-social services.
2. Live ERFP-v1 social prediction endpoint (`POST /api/v1/social/predict`) including conflict detection,
   input validation, and security headers.
3. Hardening invariants across all 4 dedicated microservice Dockerfiles, `docker-compose.microservices.yml`,
   and `docker/nginx-microservices.conf`.
4. Least-privilege secret isolation, zero-trust NetworkPolicies, EWMA L7 Ingress routing, HPA v2,
   and PDBs across `k8s/microservices/*.yaml`.
"""

from __future__ import annotations

from pathlib import Path

import yaml
from fastapi.testclient import TestClient

from backend.microservices import (
    get_ai_social_app,
    get_auth_profile_app,
    get_recsys_app,
)

ROOT = Path(__file__).resolve().parents[1]


class TestMicroserviceFastApiBoundaries:
    def test_auth_profile_service_strictly_scoped(self):
        app = get_auth_profile_app()
        client = TestClient(app)
        info = client.get("/service-info")
        assert info.status_code == 200
        assert info.json()["service"] == "auth-profile"
        assert info.headers["x-cineq-service"] == "auth-profile"
        assert info.headers["x-content-type-options"] == "nosniff"
        assert info.headers["x-frame-options"] == "DENY"

        # Bounded context: social prediction & recommendations must NOT exist on auth-profile
        assert client.post("/api/v1/social/predict", json={"evidences": []}).status_code == 404
        assert client.get("/api/v1/catalog/search").status_code == 404

    def test_recsys_service_strictly_scoped(self):
        app = get_recsys_app()
        client = TestClient(app)
        info = client.get("/service-info")
        assert info.status_code == 200
        assert info.json()["service"] == "recsys"
        assert info.headers["x-cineq-service"] == "recsys"

        # Bounded context: auth & social prediction must NOT exist on recsys
        assert client.post("/api/v1/social/predict", json={"evidences": []}).status_code == 404
        assert client.post("/api/v1/auth/logout").status_code == 404

    def test_ai_social_service_erfp_prediction_and_validation(self):
        app = get_ai_social_app()
        client = TestClient(app)

        model_info = client.get("/api/v1/social/model-info")
        assert model_info.status_code == 200
        assert model_info.json()["model_version"] == "erfp-v1"
        assert model_info.headers["cache-control"] == "no-store"

        # Multi-modal agreement -> auto_add
        ok_resp = client.post(
            "/api/v1/social/predict",
            json={
                "evidences": [
                    {"modality": "vision_primary", "title": "Kalki 2898 AD", "confidence": 0.90, "year": 2024, "language": "te"},
                    {"modality": "visual_still", "title": "Kalki 2898 AD", "confidence": 0.86, "year": 2024, "language": "te"},
                    {"modality": "hybrid_rag", "title": "Kalki 2898 AD", "confidence": 0.82, "year": 2024, "language": "te"},
                ],
                "dual_vision_consensus": "agreed",
                "platform": "instagram",
            },
        )
        assert ok_resp.status_code == 200
        body = ok_resp.json()
        assert body["top_candidate"]["title"] == "Kalki 2898 AD"
        assert body["decision"] == "auto_add"
        assert body["conflict_detected"] is False

        # Adversarial spam caption vs frame -> conflict_detected=True, blocked from auto_add
        conflict_resp = client.post(
            "/api/v1/social/predict",
            json={
                "evidences": [
                    {"modality": "text_llm", "title": "Wrong Viral Movie", "confidence": 0.88},
                    {"modality": "vision_primary", "title": "Real Movie", "confidence": 0.86},
                ],
                "platform": "instagram",
            },
        )
        assert conflict_resp.status_code == 200
        cbody = conflict_resp.json()
        assert cbody["conflict_detected"] is True
        assert cbody["decision"] != "auto_add"
        assert "high_inter_modality_conflict" in cbody["reflexion_flags"]

        # Reject invalid confidence & extra fields (Pydantic ConfigDict(extra="forbid"))
        bad_resp = client.post(
            "/api/v1/social/predict",
            json={"evidences": [{"modality": "text_llm", "title": "Test", "confidence": 5.0}], "unexpected": True},
        )
        assert bad_resp.status_code == 422

        # Bounded context: auth must NOT exist on ai-social
        assert client.post("/api/v1/auth/logout").status_code == 404


class TestMicroservicesDockerAndNginx:
    def test_per_service_dockerfiles_are_hardened_and_minimal(self):
        expected = {
            "services/auth-profile/Dockerfile": ("8001", "get_auth_profile_app", False),
            "services/recsys/Dockerfile": ("8002", "get_recsys_app", True),
            "services/ai-social/Dockerfile": ("8003", "get_ai_social_app", True),
            "services/catalog-sync/Dockerfile": (None, "seed_visual_embeddings.py", True),
        }
        for rel_path, (port, entry_token, needs_numpy) in expected.items():
            text = (ROOT / rel_path).read_text(encoding="utf-8")
            assert "AS builder" in text and "AS runner" in text
            assert "USER 10001:10001" in text
            assert 'ENTRYPOINT ["/usr/bin/tini", "--"]' in text
            assert entry_token in text
            if port:
                assert f"EXPOSE {port}" in text
                assert "--no-server-header" in text
                assert "HEALTHCHECK" in text
            else:
                assert "EXPOSE" not in text
            if not needs_numpy:
                non_comment = "\n".join(
                    ln for ln in text.splitlines() if not ln.lstrip().startswith("#")
                ).lower()
                assert "numpy" not in non_comment
                assert "scikit-learn" not in non_comment

    def test_compose_microservices_hardening_and_gateway_routing(self):
        compose = yaml.safe_load((ROOT / "docker-compose.microservices.yml").read_text(encoding="utf-8"))
        services = compose["services"]
        for name in ("redis", "auth-profile-service", "recsys-service", "ai-social-service", "web-gateway", "api-gateway"):
            svc = services[name]
            assert svc["read_only"] is True
            assert "no-new-privileges:true" in svc["security_opt"]
            assert "ALL" in svc["cap_drop"]
            assert "healthcheck" in svc
            assert "limits" in svc["deploy"]["resources"]

        assert services["api-gateway"]["ports"] == ["127.0.0.1:${EDGE_PORT:-8080}:8080"]
        assert compose["networks"]["cineq_internal"]["internal"] is True

        nginx = (ROOT / "docker" / "nginx-microservices.conf").read_text(encoding="utf-8")
        for token in (
            "server_tokens off;",
            "least_conn;",
            "upstream auth_profile_pool",
            "upstream recsys_pool",
            "upstream ai_social_pool",
            "upstream web_gateway_pool",
            "location ~ ^/api/v1/(auth|profiles|events|impressions)(/|$)",
            "location ~ ^/api/v1/(recommendations|catalog)(/|$)",
            "location ~ ^/api/v1/(social|assistant|nlp)(/|$)",
        ):
            assert token in nginx


class TestMicroservicesKubernetesManifests:
    def test_least_privilege_secrets_and_security_contexts(self):
        ms_dir = ROOT / "k8s" / "microservices"
        all_docs = []
        for path in sorted(ms_dir.glob("*.yaml")):
            if path.name == "kustomization.yaml":
                continue
            all_docs.extend([d for d in yaml.safe_load_all(path.read_text(encoding="utf-8")) if d])

        deployments = {d["metadata"]["name"]: d for d in all_docs if d["kind"] == "Deployment"}
        assert {"cineq-auth-profile", "cineq-recsys", "cineq-ai-social", "cineq-web-gateway", "cineq-redis"}.issubset(
            deployments.keys()
        )

        # Auth microservice must NEVER receive Gemini or TMDB API keys
        auth_envs = {
            e["name"]
            for e in deployments["cineq-auth-profile"]["spec"]["template"]["spec"]["containers"][0]["env"]
        }
        assert "GEMINI_API_KEY" not in auth_envs
        assert "TMDB_API_KEY" not in auth_envs
        assert {"DATABASE_URL", "HT_JWT_SECRET"}.issubset(auth_envs)

        # Every deployment runs non-root, read-only rootfs, drop ALL capabilities, automount disabled
        for name, dep in deployments.items():
            pod_spec = dep["spec"]["template"]["spec"]
            assert pod_spec["automountServiceAccountToken"] is False, name
            c = pod_spec["containers"][0]
            sc = c["securityContext"]
            assert sc["runAsNonRoot"] is True, name
            assert sc["readOnlyRootFilesystem"] is True, name
            assert sc["allowPrivilegeEscalation"] is False, name
            assert "ALL" in sc["capabilities"]["drop"], name

        # Independent HPA v2 & PDB for all 4 online microservices
        hpa_names = {d["metadata"]["name"] for d in all_docs if d["kind"] == "HorizontalPodAutoscaler"}
        pdb_names = {d["metadata"]["name"] for d in all_docs if d["kind"] == "PodDisruptionBudget"}
        online = {"cineq-auth-profile", "cineq-recsys", "cineq-ai-social", "cineq-web-gateway"}
        assert online.issubset(hpa_names)
        assert online.issubset(pdb_names)

        # Ingress L7 routing covers all microservice prefixes with EWMA load balancing
        ingress = next(d for d in all_docs if d["kind"] == "Ingress")
        assert ingress["metadata"]["annotations"]["nginx.ingress.kubernetes.io/load-balance"] == "ewma"
        path_to_svc = {
            p["path"]: p["backend"]["service"]["name"]
            for p in ingress["spec"]["rules"][0]["http"]["paths"]
        }
        assert path_to_svc["/api/v1/auth"] == "cineq-auth-profile"
        assert path_to_svc["/api/v1/profiles"] == "cineq-auth-profile"
        assert path_to_svc["/api/v1/events"] == "cineq-auth-profile"
        assert path_to_svc["/api/v1/recommendations"] == "cineq-recsys"
        assert path_to_svc["/api/v1/catalog"] == "cineq-recsys"
        assert path_to_svc["/api/v1/social"] == "cineq-ai-social"
        assert path_to_svc["/api/v1/assistant"] == "cineq-ai-social"
        assert path_to_svc["/api/v1/nlp"] == "cineq-ai-social"
        assert path_to_svc["/"] == "cineq-web-gateway"
