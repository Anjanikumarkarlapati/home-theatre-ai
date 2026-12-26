import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import manifest from "@/app/manifest";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";

describe("Task 5.3: PWA Shortcuts, Instagram share_target, Sitemap, Robots & JSON-LD SEO", () => {
  it("exports CineQ manifest with share_target and 4 PWA shortcuts", () => {
    const m = manifest() as ReturnType<typeof manifest> & {
      share_target?: { action: string; method: string; params: Record<string, string> };
      shortcuts?: Array<{ name: string; url: string }>;
    };
    expect(m.name).toBe("CineQ");
    expect(m.short_name).toBe("CineQ");
    expect(m.share_target?.action).toContain("/share/");
    expect(m.shortcuts?.length).toBe(4);
    expect(m.shortcuts?.some((s) => s.url.includes("action=surprise"))).toBe(true);
    expect(m.shortcuts?.some((s) => s.url.includes("/share/"))).toBe(true);
  });

  it("exports static-compatible sitemap and robots rules", () => {
    const sm = sitemap();
    expect(sm.length).toBeGreaterThanOrEqual(3);
    const rb = robots();
    expect(rb.sitemap).toContain("sitemap.xml");
  });

  it("embeds XSS-escaped Schema.org WebApplication JSON-LD in layout.tsx", () => {
    const layout = readFileSync(resolve(__dirname, "../app/layout.tsx"), "utf-8");
    expect(layout).toContain("application/ld+json");
    expect(layout).toContain('replace(/</g, "\\\\u003c")');
    expect(layout).toContain("WebApplication");
  });
});
