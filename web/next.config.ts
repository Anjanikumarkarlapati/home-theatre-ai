import fs from "fs";
import path from "path";
import type { NextConfig } from "next";

const basePath = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/+$/, "");
const isStaticExport =
  process.env.HT_STATIC_EXPORT === "1" || Boolean(process.env.NEXT_PUBLIC_BASE_PATH);
const repoRoot = path.join(__dirname, "..");

const SERVER_ONLY_FALLBACK_ENV_KEYS = new Set([
  "GEMINI_API_KEY_1",
  "GEMINI_API_KEY_2",
  "GEMINI_API_KEY",
  "GEMINI_BUILD_API_KEY",
  "GEMINI_MODEL",
  "GEMINI_NLU_MODEL",
  "GEMINI_SHARE_MODEL",
  "GEMINI_SHARE_VISION_MODEL",
  "GEMINI_KEY_COOLDOWN_MS",
  "NVIDIA_NIM_API_KEY",
  "NVIDIA_NIM_API_KEYS",
  "NVIDIA_NIM_BASE_URL",
  "NVIDIA_NIM_TEXT_MODEL",
  "NVIDIA_NIM_VISION_MODEL",
  "NIM_KEY_COOLDOWN_MS",
  "TMDB_API_KEY",
  "DATABASE_URL",
  "CATALOG_DATABASE_URL",
  "NEON_AUTH_URL",
  "NEON_AUTH_JWKS_URL",
  "REDIS_URL",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "META_OEMBED_TOKEN",
  "META_OEMBED_TOKENLESS",
  "API_ALLOWED_ORIGINS",
  "API_ALLOWED_PREVIEW_ORIGINS",
]);

/**
 * Local dev parity loader: fills missing server-only env vars from repo root `.env`
 * without ever injecting secrets into `NEXT_PUBLIC_*` or running on CI/static export.
 */
function loadRootServerFallbackEnv(): void {
  if (isStaticExport || process.env.CI || process.env.VERCEL || process.env.NODE_ENV === "test") {
    return;
  }
  const rootEnvPath = path.join(repoRoot, ".env");
  if (!fs.existsSync(rootEnvPath)) return;
  const content = fs.readFileSync(rootEnvPath, "utf-8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    if (!SERVER_ONLY_FALLBACK_ENV_KEYS.has(key)) continue;
    if (process.env[key] && process.env[key]!.trim().length > 0) continue;
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (value) {
      process.env[key] = value;
    }
  }
}

loadRootServerFallbackEnv();

const isStandalone = !isStaticExport && process.env.NEXT_OUTPUT_STANDALONE === "1";

const BASE_PAGE_CSP =
  "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; frame-src 'none'; form-action 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' https://image.tmdb.org https://lh3.googleusercontent.com data: blob:; media-src 'self' blob:; connect-src 'self' https://home-theatre-ai.vercel.app https://*.neon.tech https://*.supabase.co wss://*.supabase.co https://*.onrender.com https://*.railway.app https://*.fly.dev https://*.run.app; worker-src 'self'; manifest-src 'self'";
const PAGE_CSP =
  process.env.VERCEL === "1" || process.env.HT_ENFORCE_HTTPS_CSP === "1"
    ? `${BASE_PAGE_CSP}; upgrade-insecure-requests`
    : BASE_PAGE_CSP;
const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'";

const GLOBAL_SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "Permissions-Policy", value: "camera=(), geolocation=(), payment=(), usb=(), browsing-topics=(), microphone=(self)" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin-allow-popups" },
  { key: "Cross-Origin-Resource-Policy", value: "same-origin" },
  { key: "X-DNS-Prefetch-Control", value: "off" },
];

const nextConfig: NextConfig = {
  ...(isStaticExport
    ? { output: "export" as const, typescript: { tsconfigPath: "tsconfig.build.json" } }
    : isStandalone
      ? { output: "standalone" as const }
      : {}),
  poweredByHeader: false,
  compress: true,
  outputFileTracingRoot: repoRoot,
  turbopack: {
    root: repoRoot,
  },
  allowedDevOrigins: [
    "**.run.app",
    "localhost",
    "127.0.0.1",
  ],
  trailingSlash: true,
  skipTrailingSlashRedirect: true,
  images: {
    formats: ["image/avif", "image/webp"],
    unoptimized: isStaticExport,
    remotePatterns: [
      { protocol: "https", hostname: "image.tmdb.org" },
      { protocol: "https", hostname: "lh3.googleusercontent.com" },
    ],
  },
  basePath,
  assetPrefix: basePath ? `${basePath}/` : undefined,
  ...(!isStaticExport
    ? {
        async headers() {
          return [
            {
              source: "/:path*",
              headers: [
                ...GLOBAL_SECURITY_HEADERS,
                { key: "Content-Security-Policy", value: PAGE_CSP },
              ],
            },
            {
              source: "/api/:path*",
              headers: [
                ...GLOBAL_SECURITY_HEADERS,
                { key: "Cross-Origin-Resource-Policy", value: "cross-origin" },
                { key: "Content-Security-Policy", value: API_CSP },
                { key: "Cache-Control", value: "no-store, max-age=0" },
                { key: "Pragma", value: "no-cache" },
              ],
            },
          ];
        },
      }
    : {}),
};

export default nextConfig;
