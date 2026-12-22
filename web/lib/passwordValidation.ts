export type PasswordStrengthLevel = "weak" | "fair" | "strong";

export interface PasswordStrength {
  level: PasswordStrengthLevel;
  score: 1 | 2 | 3;
  label: "Weak" | "Fair" | "Strong";
  hint: string;
}

export interface PasswordPairValidation {
  valid: boolean;
  error: string | null;
  confirmError: string | null;
  matches: boolean;
  strength: PasswordStrength | null;
}

export const MIN_PASSWORD_LEN = 8;
export const MAX_PASSWORD_LEN = 128;

export function getPasswordStrength(password: string): PasswordStrength | null {
  if (!password) return null;

  let points = 0;
  if (password.length >= 8) points += 1;
  if (password.length >= 12) points += 1;
  if (/[a-z]/.test(password) && /[A-Z]/.test(password)) points += 1;
  if (/\d/.test(password)) points += 1;
  if (/[^a-zA-Z0-9\s]/.test(password)) points += 1;

  if (password.length >= 10 && points >= 4) {
    return {
      level: "strong",
      score: 3,
      label: "Strong",
      hint: "Great password length and variety.",
    };
  }
  if (password.length >= 6 && points >= 2) {
    return {
      level: "fair",
      score: 2,
      label: "Fair",
      hint: "Add length or symbols for stronger protection.",
    };
  }
  return {
    level: "weak",
    score: 1,
    label: "Weak",
    hint: "Use 8+ characters with a mix of letters and numbers.",
  };
}

export function validateNewPasswordPair(
  password: string,
  confirmPassword: string,
  opts: { optional?: boolean } = {}
): PasswordPairValidation {
  const optional = Boolean(opts.optional);

  if (password.length === 0 && confirmPassword.length === 0) {
    if (optional) {
      return {
        valid: true,
        error: null,
        confirmError: null,
        matches: true,
        strength: null,
      };
    }
    return {
      valid: false,
      error: `Enter a password between ${MIN_PASSWORD_LEN} and ${MAX_PASSWORD_LEN} characters.`,
      confirmError: null,
      matches: false,
      strength: null,
    };
  }

  const strength = getPasswordStrength(password);

  if (password.length === 0 && confirmPassword.length > 0) {
    return {
      valid: false,
      error: "Enter your password first.",
      confirmError: "Passwords do not match.",
      matches: false,
      strength: null,
    };
  }

  if (password.length > MAX_PASSWORD_LEN) {
    return {
      valid: false,
      error: `Password must be ${MAX_PASSWORD_LEN} characters or fewer.`,
      confirmError: null,
      matches: false,
      strength,
    };
  }

  if (password.length < MIN_PASSWORD_LEN) {
    return {
      valid: false,
      error: `Password must be at least ${MIN_PASSWORD_LEN} characters.`,
      confirmError: null,
      matches: false,
      strength,
    };
  }

  if (confirmPassword.length === 0) {
    return {
      valid: false,
      error: null,
      confirmError: "Please confirm your password.",
      matches: false,
      strength,
    };
  }

  if (password !== confirmPassword) {
    return {
      valid: false,
      error: null,
      confirmError: "Passwords do not match.",
      matches: false,
      strength,
    };
  }

  return {
    valid: true,
    error: null,
    confirmError: null,
    matches: true,
    strength,
  };
}
