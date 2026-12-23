import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const WEB_ROOT = resolve(__dirname, "..");

const LEGACY_HEX_RE =
  /#(0e0d0b|141210|181613|1b1916|25221d|131210|f0ebe1|b5ada0|8f877b|e66c49|f07e5d|c9a461|f2d08a|63b58b)\b/i;

function hexToRelativeLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const linearize = (c: number) =>
    c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = hexToRelativeLuminance(fg);
  const l2 = hexToRelativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function collectFiles(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectFiles(full, exts));
    } else if (exts.some((ext) => entry.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

describe("Netflix palette & Apple TV design tokens", () => {
  const globalsCss = readFileSync(join(WEB_ROOT, "app/globals.css"), "utf8");

  it("defines semantic Netflix palette tokens in globals.css", () => {
    expect(globalsCss).toContain("--color-bg-canvas: #141414;");
    expect(globalsCss).toContain("--color-bg-cinema: #000000;");
    expect(globalsCss).toContain("--color-bg-card: #181818;");
    expect(globalsCss).toContain("--color-bg-elevated: #232323;");
    expect(globalsCss).toContain("--color-accent-primary: #e50914;");
    expect(globalsCss).toContain("--color-text-primary: #ffffff;");
    expect(globalsCss).toContain("--color-text-secondary: #b3b3b3;");
    expect(globalsCss).toContain("--color-text-muted: #8c8c8c;");
  });

  it("defines Apple TV responsive typography, motion easing, and reduced-motion rules", () => {
    expect(globalsCss).toContain("--type-hero:");
    expect(globalsCss).toContain("--type-section:");
    expect(globalsCss).toContain("--ease-apple-expo:");
    expect(globalsCss).toContain("--ease-apple-quart:");
    expect(globalsCss).toContain("--ease-apple-spring:");
    expect(globalsCss).toContain("prefers-reduced-motion: reduce");
  });

  it("scopes Liquid Glass blur to desktop/phone and disables it on Smart TV & reduced transparency", () => {
    expect(globalsCss).toContain(".ht-glass {");
    expect(globalsCss).toMatch(/backdrop-filter:\s*blur\(20px\)\s*saturate\(180%\)/);
    expect(globalsCss).toContain(".ht-tv-mode .ht-glass,");
    expect(globalsCss).toContain("prefers-reduced-transparency: reduce");
    expect(globalsCss).toContain("backdrop-filter: none !important;");
  });

  it("defines 3D parallax sheen, ambient hero bleed, velocity-fast focus, and scroll-edge dissolve", () => {
    expect(globalsCss).toContain(".ht-card-sheen");
    expect(globalsCss).toContain(".ht-hero-bleed");
    expect(globalsCss).toContain('[data-focus-velocity="fast"]');
    expect(globalsCss).toContain(".ht-scroll-edge-top");
    expect(globalsCss).toContain("content-visibility: auto;");
    expect(globalsCss).toContain(".ht-magnetic");
  });

  it("meets WCAG AA contrast ratios for key text and CTA pairs", () => {
    expect(contrastRatio("#FFFFFF", "#E50914")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#FFFFFF", "#141414")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#B3B3B3", "#141414")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#8C8C8C", "#181818")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#46D369", "#141414")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#F5C518", "#141414")).toBeGreaterThanOrEqual(4.5);
  });

  it("leaves zero legacy Matinee palette hex tokens in app, components, or logo.svg", () => {
    const targets = [
      ...collectFiles(join(WEB_ROOT, "app"), [".ts", ".tsx", ".css"]),
      ...collectFiles(join(WEB_ROOT, "components"), [".ts", ".tsx"]),
      join(WEB_ROOT, "public/logo.svg"),
    ];
    const offenders = targets
      .map((file) => {
        const content = readFileSync(file, "utf8");
        const match = content.match(LEGACY_HEX_RE);
        return match ? `${file}: ${match[0]}` : null;
      })
      .filter((x): x is string => Boolean(x));

    expect(offenders).toEqual([]);
  });
});
