import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GET as healthzGet } from "@/app/api/healthz/route";

const REPO_ROOT = path.resolve(process.cwd(), "..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

describe("Security headers and /api/healthz probe", () => {
  it("returns 200 OK with strict no-store and nosniff headers and zero secrets", async () => {
    const response = await healthzGet();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");

    const body = (await response.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.status).toBe("ok");
    const serialized = JSON.stringify(body);
    expect(serialized).not.toMatch(/AIza|postgres|SECRET|TOKEN/i);
  });

  it("enforces global security headers and conditional standalone output in web/next.config.ts", () => {
    const nextConfig = readRepoFile("web/next.config.ts");
    expect(nextConfig).toContain('NEXT_OUTPUT_STANDALONE === "1"');
    expect(nextConfig).toContain("X-Content-Type-Options");
    expect(nextConfig).toContain("Referrer-Policy");
    expect(nextConfig).toContain("Permissions-Policy");
    expect(nextConfig).toContain("Strict-Transport-Security");
    expect(nextConfig).toContain("Cross-Origin-Opener-Policy");
    expect(nextConfig).toContain("no-store, max-age=0");
  });

  it("caps frame payloads and sets no-store headers in /api/resolve-shared-link", () => {
    const route = readRepoFile("web/app/api/resolve-shared-link/route.ts");
    expect(route).toContain("NO_STORE_HEADERS");
    expect(route).toContain("Cache-Control");
    expect(route).toContain(".slice(0, 8)");
  });
});

describe("Docker hardening invariants", () => {
  it("excludes secrets, keystores, and local caches in .dockerignore", () => {
    const dockerignore = readRepoFile(".dockerignore");
    expect(dockerignore).toContain(".env");
    expect(dockerignore).toContain("*.keystore");
    expect(dockerignore).toContain(".git");
    expect(dockerignore).toContain(".gemini_cache.json");
  });

  it("builds non-root multi-stage images with init and healthchecks", () => {
    const webDockerfile = readRepoFile("web/Dockerfile");
    expect(webDockerfile).toContain("USER 10001:10001");
    expect(webDockerfile).toContain("dumb-init");
    expect(webDockerfile).toContain("/api/healthz");
    expect(webDockerfile).toContain("NEXT_OUTPUT_STANDALONE=1");

    const backendDockerfile = readRepoFile("backend/Dockerfile");
    expect(backendDockerfile).toContain("USER 10001:10001");
    expect(backendDockerfile).toContain("tini");
    expect(backendDockerfile).toContain("/healthz");
    expect(backendDockerfile).toContain("--no-server-header");
    expect(backendDockerfile).toContain("--limit-concurrency");
  });

  it("hardens docker-compose.yml with Nginx least_conn load balancer, replicated scaling, read_only rootfs, cap_drop ALL, and loopback edge bind", () => {
    const compose = readRepoFile("docker-compose.yml");
    expect(compose).toContain("read_only: true");
    expect(compose).toContain("no-new-privileges:true");
    expect(compose).toContain("- ALL");
    expect(compose).toContain("nginxinc/nginx-unprivileged");
    expect(compose).toContain("127.0.0.1:${EDGE_PORT:-8080}:8080");
    expect(compose).toContain("endpoint_mode: dnsrr");
    expect(compose).toContain("order: start-first");
    expect(compose).not.toMatch(/AIza[0-9A-Za-z_-]{20,}/);

    const nginxConf = readRepoFile("docker/nginx.conf");
    expect(nginxConf).toContain("least_conn;");
    expect(nginxConf).toContain("resolver 127.0.0.11");
    expect(nginxConf).toContain("server_tokens off;");
    expect(nginxConf).toContain("proxy_next_upstream error timeout http_502 http_503 http_504;");
    expect(nginxConf).toContain("limit_req_zone");
  });
});

describe("Kubernetes restricted PodSecurity, load balancing, and autoscaling manifests", () => {
  it("enforces restricted Pod Security Standards on the cineq namespace", () => {
    const ns = readRepoFile("k8s/namespace.yaml");
    expect(ns).toContain("pod-security.kubernetes.io/enforce: restricted");
    expect(ns).toContain("pod-security.kubernetes.io/audit: restricted");
    expect(ns).toContain("pod-security.kubernetes.io/warn: restricted");
  });

  it("disables service account token automounting for every ServiceAccount", () => {
    const sa = readRepoFile("k8s/serviceaccount.yaml");
    const matches = sa.match(/automountServiceAccountToken:\s*false/g) ?? [];
    expect(matches.length).toBeGreaterThanOrEqual(3);
  });

  it("enforces non-root, readOnlyRootFilesystem, drop ALL, seccomp, multi-zone spread, and probes on workloads", () => {
    for (const file of [
      "k8s/backend-deployment.yaml",
      "k8s/web-deployment.yaml",
      "k8s/cronjob-catalog-sync.yaml",
    ]) {
      const yaml = readRepoFile(file);
      expect(yaml, file).toContain("runAsNonRoot: true");
      expect(yaml, file).toContain("runAsUser: 10001");
      expect(yaml, file).toContain("readOnlyRootFilesystem: true");
      expect(yaml, file).toContain("allowPrivilegeEscalation: false");
      expect(yaml, file).toContain("type: RuntimeDefault");
      expect(yaml, file).toContain("automountServiceAccountToken: false");
      expect(yaml, file).toContain("- ALL");
      expect(yaml, file).not.toContain(":latest");
    }

    const backendDep = readRepoFile("k8s/backend-deployment.yaml");
    expect(backendDep).toContain("path: /healthz");
    expect(backendDep).toContain("path: /readyz");
    expect(backendDep).toContain("topology.kubernetes.io/zone");
    expect(backendDep).toContain("podAntiAffinity");

    const webDep = readRepoFile("k8s/web-deployment.yaml");
    expect(webDep).toContain("path: /api/healthz");
    expect(webDep).toContain("topology.kubernetes.io/zone");
    expect(webDep).toContain("podAntiAffinity");
  });

  it("configures default-deny NetworkPolicies blocking metadata and RFC1918 egress", () => {
    const netpol = readRepoFile("k8s/networkpolicy.yaml");
    expect(netpol).toContain("name: default-deny-all");
    expect(netpol).toContain("169.254.0.0/16");
    expect(netpol).toContain("10.0.0.0/8");
    expect(netpol).toContain("172.16.0.0/12");
    expect(netpol).toContain("192.168.0.0/16");
  });

  it("includes EWMA Ingress load balancing, PreferClose Services, HPA burst/anti-flap policies, PDB, ResourceQuota, and placeholder-only Secret template", () => {
    const hpa = readRepoFile("k8s/hpa.yaml");
    expect(hpa).toContain("apiVersion: autoscaling/v2");
    expect(hpa).toContain("selectPolicy: Max");
    expect(hpa).toContain("selectPolicy: Min");
    expect(hpa).toContain("stabilizationWindowSeconds: 300");

    const pdb = readRepoFile("k8s/pdb.yaml");
    expect(pdb).toContain("kind: PodDisruptionBudget");
    expect(pdb).toContain("minAvailable: 1");

    const quota = readRepoFile("k8s/resourcequota.yaml");
    expect(quota).toContain("kind: ResourceQuota");
    expect(quota).toContain("kind: LimitRange");

    const backendSvc = readRepoFile("k8s/backend-service.yaml");
    expect(backendSvc).toContain("trafficDistribution: PreferClose");
    const webSvc = readRepoFile("k8s/web-service.yaml");
    expect(webSvc).toContain("trafficDistribution: PreferClose");

    const ingress = readRepoFile("k8s/ingress.yaml");
    expect(ingress).toContain('ssl-redirect: "true"');
    expect(ingress).toContain('hsts: "true"');
    expect(ingress).toContain('load-balance: "ewma"');
    expect(ingress).toContain("upstream-keepalive-connections");
    expect(ingress).toContain("proxy-next-upstream-tries");

    const secretExample = readRepoFile("k8s/secret.example.yaml");
    expect(secretExample).toContain("REPLACE_WITH_");
    expect(secretExample).not.toMatch(/AIza[0-9A-Za-z_-]{20,}/);
    expect(secretExample).not.toMatch(/postgres(ql)?:\/\/[^R]/);
  });
});
