import { describe, expect, it } from "vitest";
import {
  createRailFocusMemory,
  findBestSpatialCandidate,
  type RectLike,
  type SpatialCandidate,
} from "../lib/spatialNav";

function rect(x: number, y: number, w = 160, h = 240): RectLike {
  return { left: x, right: x + w, top: y, bottom: y + h, width: w, height: h };
}

describe("spatialNav 4-direction engine", () => {
  const grid: Array<SpatialCandidate<string>> = [
    { item: "r0c0", rect: rect(0, 0) },
    { item: "r0c1", rect: rect(180, 0) },
    { item: "r0c2", rect: rect(360, 0) },
    { item: "r1c0", rect: rect(0, 280) },
    { item: "r1c1", rect: rect(180, 280) },
    { item: "r1c2", rect: rect(360, 280) },
  ];

  it("navigates cleanly in all 4 cardinal directions", () => {
    const center = grid.find((c) => c.item === "r0c1")!;
    const others = grid.filter((c) => c.item !== "r0c1");

    expect(findBestSpatialCandidate(center.rect, others, "right")).toBe("r0c2");
    expect(findBestSpatialCandidate(center.rect, others, "left")).toBe("r0c0");
    expect(findBestSpatialCandidate(center.rect, others, "down")).toBe("r1c1");
    expect(findBestSpatialCandidate(center.rect, others, "up")).toBeNull();
  });

  it("avoids diagonal traps by penalizing off-axis drift", () => {
    const origin = rect(180, 0);
    const candidates: Array<SpatialCandidate<string>> = [
      // Closer vertically but shifted far right
      { item: "diagonal_near", rect: rect(520, 240) },
      // Directly aligned below, slightly further vertically
      { item: "aligned_below", rect: rect(180, 320) },
    ];
    expect(findBestSpatialCandidate(origin, candidates, "down")).toBe("aligned_below");
  });

  it("remembers and recalls the last focused movie card per rail", () => {
    const mem = createRailFocusMemory();
    expect(mem.recall("rail-new_arrivals")).toBeNull();
    mem.remember("rail-new_arrivals", "1634301");
    mem.remember("rail-taste_home", "1407432");
    expect(mem.recall("rail-new_arrivals")).toBe("1634301");
    expect(mem.recall("rail-taste_home")).toBe("1407432");
    mem.clear();
    expect(mem.recall("rail-new_arrivals")).toBeNull();
  });
});
