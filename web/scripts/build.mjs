import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const webDir = path.resolve(__dirname, "..");
const apiDir = path.join(webDir, "app", "api");
const nextTypesDir = path.join(webDir, ".next", "types");
const nextBin = require.resolve("next/dist/bin/next");

const isStaticExport =
  process.env.HT_STATIC_EXPORT === "1" ||
  Boolean((process.env.NEXT_PUBLIC_BASE_PATH || "").trim());

function moveDir(src, dst) {
  try {
    fs.renameSync(src, dst);
  } catch (err) {
    if (err && err.code === "EXDEV") {
      fs.cpSync(src, dst, { recursive: true });
      fs.rmSync(src, { recursive: true, force: true });
    } else {
      throw err;
    }
  }
}

let stashRoot = "";
let stashedApiDir = "";
let restored = false;

function restoreApi() {
  if (restored) return;
  restored = true;
  if (stashedApiDir && fs.existsSync(stashedApiDir)) {
    if (!fs.existsSync(apiDir)) {
      moveDir(stashedApiDir, apiDir);
    }
    fs.rmSync(stashRoot, { recursive: true, force: true });
  }
}

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    restoreApi();
    process.exit(130);
  });
}

try {
  if (isStaticExport && fs.existsSync(apiDir)) {
    stashRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cineq-api-stash-"));
    stashedApiDir = path.join(stashRoot, "api");
    moveDir(apiDir, stashedApiDir);
    // Clear stale dynamic-route generated types from any previous non-export build.
    if (fs.existsSync(nextTypesDir)) {
      fs.rmSync(nextTypesDir, { recursive: true, force: true });
    }
  }

  const extraArgs = process.argv.slice(2);
  const res = spawnSync(process.execPath, [nextBin, "build", ...extraArgs], {
    cwd: webDir,
    env: process.env,
    stdio: "inherit",
  });

  if (res.error) {
    throw res.error;
  }
  process.exitCode = typeof res.status === "number" ? res.status : 1;
} finally {
  restoreApi();
}
