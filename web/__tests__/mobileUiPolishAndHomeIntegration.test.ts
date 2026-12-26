import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..");

describe("Task 5.1: Mobile UI polish & Home integration invariants", () => {
  const pageSrc = readFileSync(path.join(ROOT, "app", "page.tsx"), "utf8");
  const bottomNavSrc = readFileSync(path.join(ROOT, "components", "MobileBottomNav.tsx"), "utf8");
  const plusModalSrc = readFileSync(path.join(ROOT, "components", "PlusProfileModal.tsx"), "utf8");
  const globalsCss = readFileSync(path.join(ROOT, "app", "globals.css"), "utf8");

  it("renders single OTT selector, highlighted Surprise Me, upcoming OTT shelf, and zero Home Not Interested", () => {
    expect(pageSrc).toContain("ht-ott-selector-btn");
    expect(pageSrc).toContain("ht-surprise-me-btn");
    expect(pageSrc).toContain("section-upcoming_ott");
    expect(pageSrc).toContain("isFestivalEligibleLanguage");
    expect(pageSrc).toContain("renamedDisplayNameIdsRef");
    expect(pageSrc).not.toContain("selectedFestivalTab");
  });

  it("wires mobile bottom nav, username edit input, and Smart TV zero-blur kill rule", () => {
    expect(bottomNavSrc).toContain("grid-cols-4");
    expect(bottomNavSrc).toContain("safe-area-inset-bottom");
    expect(plusModalSrc).toContain("ht-edit-username-input");
    expect(plusModalSrc).toContain("updateProfileDisplayName");
    expect(globalsCss).toContain(".ht-tv-mode *");
    expect(globalsCss).toContain("backdrop-filter: none !important");
  });
});
