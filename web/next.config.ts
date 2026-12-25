import path from "path";
import type { NextConfig } from "next";

const basePath = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/+$/, "");
const isStaticExport =
  process.env.HT_STATIC_EXPORT === "1" || Boolean(process.env.NEXT_PUBLIC_BASE_PATH);
const repoRoot = path.join(__dirname, "..");

const nextConfig: NextConfig = {
  ...(isStaticExport ? { output: "export" as const } : {}),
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
  images: {
    unoptimized: true,
  },
  basePath,
  assetPrefix: basePath ? `${basePath}/` : undefined,
};

export default nextConfig;
