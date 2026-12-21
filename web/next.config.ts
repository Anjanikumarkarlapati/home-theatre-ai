import fs from "fs";
import path from "path";
import type { NextConfig } from "next";

const basePath = (process.env.NEXT_PUBLIC_BASE_PATH || "").replace(/\/+$/, "");
const hasLocalNext = fs.existsSync(path.join(__dirname, "node_modules", "next", "package.json"));
const workspaceRoot = hasLocalNext ? __dirname : path.join(__dirname, "..");

const nextConfig: NextConfig = {
  output: "export",
  outputFileTracingRoot: workspaceRoot,
  turbopack: {
    root: workspaceRoot,
  },
  trailingSlash: true,
  images: {
    unoptimized: true,
  },
  basePath,
  assetPrefix: basePath ? `${basePath}/` : undefined,
};

export default nextConfig;
