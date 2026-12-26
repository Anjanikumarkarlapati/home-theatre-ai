import { describe, expect, it } from "vitest";
import {
  detectSuspiciousMassWipe,
  sanitizeProfileStatePayload,
} from "@/lib/server/profileStateService";

describe("profileStateService mass-wipe circuit breaker", () => {
  it("blocks clearing >= 3 ratings down to 0 without explicit confirmation", () => {
    const err = detectSuspiciousMassWipe(
      { ratings: 8, watchlist: 1, watched: 6 },
      { ratings: 0, watchlist: 1, watched: 6 },
      false
    );
    expect(err).toMatch(/ratings/i);
    expect(err).toMatch(/8 -> 0/);
  });

  it("blocks clearing >= 3 watchlist or watched items down to 0 without confirmation", () => {
    expect(
      detectSuspiciousMassWipe(
        { ratings: 1, watchlist: 18, watched: 1 },
        { ratings: 1, watchlist: 0, watched: 1 },
        false
      )
    ).toMatch(/watchlist/i);

    expect(
      detectSuspiciousMassWipe(
        { ratings: 1, watchlist: 1, watched: 3 },
        { ratings: 1, watchlist: 1, watched: 0 },
        false
      )
    ).toMatch(/watched/i);
  });

  it("allows normal single-item removals, partial clears, and small (<=2) clears", () => {
    expect(
      detectSuspiciousMassWipe(
        { ratings: 8, watchlist: 18, watched: 6 },
        { ratings: 7, watchlist: 17, watched: 5 },
        false
      )
    ).toBeNull();

    expect(
      detectSuspiciousMassWipe(
        { ratings: 2, watchlist: 1, watched: 2 },
        { ratings: 0, watchlist: 0, watched: 0 },
        false
      )
    ).toBeNull();
  });

  it("allows >= 3 -> 0 clears when confirmMassClear is explicitly true", () => {
    expect(
      detectSuspiciousMassWipe(
        { ratings: 16, watchlist: 18, watched: 8 },
        { ratings: 0, watchlist: 0, watched: 0 },
        true
      )
    ).toBeNull();
  });

  it("sanitizes confirmMassClear strictly as boolean true only", () => {
    expect(sanitizeProfileStatePayload({ syncMode: "authoritative" }).confirmMassClear).toBe(false);
    expect(sanitizeProfileStatePayload({ confirmMassClear: "true" }).confirmMassClear).toBe(false);
    expect(sanitizeProfileStatePayload({ confirmMassClear: true }).confirmMassClear).toBe(true);
  });
});
