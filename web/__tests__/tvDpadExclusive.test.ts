import { describe, expect, it } from "vitest";
import {
  findBestSpatialCandidate,
  type RectLike,
  type SpatialCandidate,
} from "../lib/spatialNav";

function rect(x: number, y: number, w: number, h: number): RectLike {
  return { left: x, right: x + w, top: y, bottom: y + h, width: w, height: h };
}

describe("TV-exclusive strictAxis D-pad geometry", () => {
  const qrBtn: SpatialCandidate<string> = {
    item: "qrBtn",
    rect: rect(448, 220, 384, 52),
  };
  const tvCodeBtn: SpatialCandidate<string> = {
    item: "tvCodeBtn",
    rect: rect(448, 286, 384, 46),
  };
  const addBtn: SpatialCandidate<string> = {
    item: "addBtn",
    rect: rect(568, 372, 144, 144),
  };
  const guestBtn: SpatialCandidate<string> = {
    item: "guestBtn",
    rect: rect(500, 580, 140, 46),
  };
  const setPwBtn: SpatialCandidate<string> = {
    item: "setPwBtn",
    rect: rect(656, 584, 110, 38),
  };

  const gateItems = [qrBtn, tvCodeBtn, addBtn, guestBtn, setPwBtn];

  function othersOf(id: string): Array<SpatialCandidate<string>> {
    return gateItems.filter((c) => c.item !== id);
  }

  it("rejects off-row diagonal jump from tvCodeBtn to setPwBtn on right when strictAxis is true", () => {
    expect(
      findBestSpatialCandidate(tvCodeBtn.rect, othersOf("tvCodeBtn"), "right", {
        strictAxis: true,
      })
    ).toBeNull();
  });

  it("preserves legacy behavior when strictAxis is omitted or false", () => {
    expect(
      findBestSpatialCandidate(tvCodeBtn.rect, othersOf("tvCodeBtn"), "right")
    ).toBe("setPwBtn");
    expect(
      findBestSpatialCandidate(tvCodeBtn.rect, othersOf("tvCodeBtn"), "right", {
        strictAxis: false,
      })
    ).toBe("setPwBtn");
  });

  it("traverses vertically across the TV Gate stack with strictAxis enabled", () => {
    expect(
      findBestSpatialCandidate(qrBtn.rect, othersOf("qrBtn"), "down", {
        strictAxis: true,
      })
    ).toBe("tvCodeBtn");
    expect(
      findBestSpatialCandidate(tvCodeBtn.rect, othersOf("tvCodeBtn"), "down", {
        strictAxis: true,
      })
    ).toBe("addBtn");
    const belowAdd = findBestSpatialCandidate(
      addBtn.rect,
      othersOf("addBtn"),
      "down",
      { strictAxis: true }
    );
    expect(["guestBtn", "setPwBtn"]).toContain(belowAdd);

    expect(
      findBestSpatialCandidate(guestBtn.rect, othersOf("guestBtn"), "up", {
        strictAxis: true,
      })
    ).toBe("addBtn");
    expect(
      findBestSpatialCandidate(addBtn.rect, othersOf("addBtn"), "up", {
        strictAxis: true,
      })
    ).toBe("tvCodeBtn");
    expect(
      findBestSpatialCandidate(tvCodeBtn.rect, othersOf("tvCodeBtn"), "up", {
        strictAxis: true,
      })
    ).toBe("qrBtn");
    expect(
      findBestSpatialCandidate(qrBtn.rect, othersOf("qrBtn"), "up", {
        strictAxis: true,
      })
    ).toBeNull();
  });

  it("allows same-row horizontal traversal between guestBtn and setPwBtn with strictAxis enabled", () => {
    expect(
      findBestSpatialCandidate(guestBtn.rect, othersOf("guestBtn"), "right", {
        strictAxis: true,
      })
    ).toBe("setPwBtn");
    expect(
      findBestSpatialCandidate(setPwBtn.rect, othersOf("setPwBtn"), "left", {
        strictAxis: true,
      })
    ).toBe("guestBtn");
  });
});
