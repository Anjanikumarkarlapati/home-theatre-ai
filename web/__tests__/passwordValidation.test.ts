import { describe, expect, it } from "vitest";
import { getPasswordStrength, validateNewPasswordPair } from "../lib/passwordValidation";

describe("passwordValidation", () => {
  it("accepts blank pair when optional and rejects when required", () => {
    expect(validateNewPasswordPair("", "", { optional: true }).valid).toBe(true);
    const req = validateNewPasswordPair("", "", { optional: false });
    expect(req.valid).toBe(false);
    expect(req.error).toContain("8 and 128");
  });

  it("requires confirmation and rejects mismatches preserving whitespace", () => {
    const missingConfirm = validateNewPasswordPair("secret123", "");
    expect(missingConfirm.valid).toBe(false);
    expect(missingConfirm.confirmError).toBe("Please confirm your password.");

    const mismatch = validateNewPasswordPair("secret123", "secret123 ");
    expect(mismatch.valid).toBe(false);
    expect(mismatch.matches).toBe(false);
    expect(mismatch.confirmError).toBe("Passwords do not match.");

    const orphanConfirm = validateNewPasswordPair("", "secret123");
    expect(orphanConfirm.valid).toBe(false);
    expect(orphanConfirm.error).toBe("Enter your password first.");
  });

  it("accepts exact matches and rejects passwords over 128 characters", () => {
    const ok = validateNewPasswordPair("  Pass!234  ", "  Pass!234  ");
    expect(ok.valid).toBe(true);
    expect(ok.matches).toBe(true);
    expect(ok.confirmError).toBeNull();

    const tooLong = "x".repeat(129);
    const res = validateNewPasswordPair(tooLong, tooLong);
    expect(res.valid).toBe(false);
    expect(res.error).toContain("128");
  });

  it("accepts arbitrary characters without composition rules but requires eight characters", () => {
    expect(validateNewPasswordPair("short7!", "short7!").valid).toBe(false);
    const arbitrary = "  密碼🌙!  ";
    expect(validateNewPasswordPair(arbitrary, arbitrary).valid).toBe(true);
  });

  it("computes weak, fair, and strong indicators", () => {
    expect(getPasswordStrength("")).toBeNull();
    expect(getPasswordStrength("abc")?.level).toBe("weak");
    expect(getPasswordStrength("cinema99")?.level).toBe("fair");
    expect(getPasswordStrength("Cinema!2026Pro")?.level).toBe("strong");
  });
});
