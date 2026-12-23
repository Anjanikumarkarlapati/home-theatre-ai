import fs from "fs";
import path from "path";
import type { NextConfig } from "next";

const basePath = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/+$/, "");
const isStaticExport =
  process.env.HT_STATIC_EXPORT === "1" || Boolean(process.env.NEXT_PUBLIC_BASE_PATH);
const hasLocalNext = fs.existsSync(path.join(__dirname, "node_modules", "next", "package.json"));
const workspaceRoot = hasLocalNext ? __dirname : path.join(__dirname, "..");

const nextConfig: NextConfig = {
  ...(isStaticExport ? { output: "export" as const } : {}),
  outputFileTracingRoot: workspaceRoot,
  turbopack: {
    root: workspaceRoot,
  },
  allowedDevOrigins: [
    "**.run.app",
    "ais-dev-7jvxeuwhraotwijgi22bp5-55822546764.asia-southeast1.run.app",
    "ais-pre-7jvxeuwhraotwijgi22bp5-55822546764.asia-southeast1.run.app",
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
