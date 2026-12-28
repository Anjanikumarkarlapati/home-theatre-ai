import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const WEB_ROOT = resolve(__dirname, "..");

describe("Task 3.1: CineQ Rebrand, Luxury CQ Logo & Surgical Plain Search Box", () => {
  it("rebrands TopNavBar desktop & mobile headers to CineQ", () => {
    const topNav = readFileSync(resolve(WEB_ROOT, "components/TopNavBar.tsx"), "utf-8");
    expect(topNav).not.toContain("Home Theatre");
    expect(topNav).toContain("Cine<span");
  });

  it("uses the simple, minimalistic CineQ geometric SVG emblem", () => {
    const svg = readFileSync(resolve(WEB_ROOT, "public/logo.svg"), "utf-8");
    expect(svg).toContain('aria-label="CineQ"');
    expect(svg).toContain("#E50914");
    expect(svg).toContain("<circle");
    expect(svg).not.toContain("<linearGradient");
  });

  it("keeps #ht-apple-search-input plain with zero orange-red focus outline", () => {
    const css = readFileSync(resolve(WEB_ROOT, "app/globals.css"), "utf-8");
    expect(css).toContain("#ht-apple-search-input:focus-visible");
    expect(css).toMatch(/#ht-apple-search-input[\s\S]*?outline:\s*none\s*!important/);
    expect(css).toMatch(/#ht-apple-search-input[\s\S]*?box-shadow:\s*none\s*!important/);
  });
});
