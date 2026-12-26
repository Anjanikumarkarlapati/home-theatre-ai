import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..");

describe("Task 5.2: TV QR Google Login, Phone Mic NLU & Google TV app guide", () => {
  const pairSrc = readFileSync(path.join(ROOT, "components", "PairPhoneModal.tsx"), "utf8");
  const remoteSrc = readFileSync(path.join(ROOT, "app", "remote", "page.tsx"), "utf8");

  it("includes Google TV companion 3-step mic guide without embedding secrets in QR code", () => {
    expect(pairSrc).toContain("Google TV");
    expect(pairSrc).toContain("TV Remote");
    expect(pairSrc).not.toContain("GEMINI_API_KEY");
    expect(pairSrc).not.toContain("NVIDIA_API_KEY");
    expect(pairSrc).not.toContain("NVIDIA_NIM_API_KEY");
  });

  it("supports tv-login approval and voice NLU companion route", () => {
    expect(remoteSrc).toContain("tv-login");
    expect(remoteSrc).toContain("remote-mic-btn");
  });
});
