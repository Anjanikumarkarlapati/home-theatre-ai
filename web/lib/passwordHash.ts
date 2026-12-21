/**
 * Pure Web Crypto PBKDF2-SHA256 password hashing and verification helper.
 * Format: pbkdf2_sha256$<iterations>$<salt_hex>$<dk_hex>
 *
 * Zero plaintext passwords are stored in source or bundles.
 * Note: Client-side lock is a household privacy gate; FastAPI + Neon Postgres
 * enforces server-side authentication when connected.
 */

export const PRIMARY_DEFAULT_HASH =
  "pbkdf2_sha256$100000$c3a7efc3cc471d914b693d79554ef2a0$1c0cd65a52d2b5d1c50d006bcbdff6e49584d5e090cf0cdda358294f793918ec";

const ITERATIONS = 100000;
const HASH_SCHEME = "pbkdf2_sha256";
const SALT_BYTES = 16;
const KEY_BITS = 256;

function getSubtleCrypto(): SubtleCrypto {
  const c = globalThis.crypto;
  if (!c || !c.subtle) {
    throw new Error("Web Crypto API is unavailable in this environment.");
  }
  return c.subtle;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  }
  return bytes;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function deriveKeyBytes(
  password: string,
  salt: Uint8Array,
  iterations: number
): Promise<Uint8Array> {
  const subtle = getSubtleCrypto();
  const encoder = new TextEncoder();
  const keyMaterial = await subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const derived = await subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: salt as BufferSource,
      iterations,
    },
    keyMaterial,
    KEY_BITS
  );
  return new Uint8Array(derived);
}

/**
 * Hash a password (length 1..128) using PBKDF2-SHA256 with a random 16-byte salt.
 */
export async function hashPassword(password: string): Promise<string> {
  if (typeof password !== "string" || password.length < 1 || password.length > 128) {
    throw new Error("Password must be between 1 and 128 characters.");
  }
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const dk = await deriveKeyBytes(password, salt, ITERATIONS);
  return `${HASH_SCHEME}$${ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(dk)}`;
}

/**
 * Verify a plaintext password against a stored PBKDF2-SHA256 hash using
 * constant-time byte comparison.
 */
export async function verifyPassword(
  password: string,
  storedHash: string | null | undefined
): Promise<boolean> {
  if (typeof password !== "string" || typeof storedHash !== "string") {
    return false;
  }
  const parts = storedHash.split("$");
  if (parts.length !== 4 || parts[0] !== HASH_SCHEME) {
    return false;
  }
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 2000000) {
    return false;
  }
  const salt = hexToBytes(parts[2]);
  const expectedDk = hexToBytes(parts[3]);
  if (!salt || !expectedDk || expectedDk.length === 0) {
    return false;
  }
  try {
    const actualDk = await deriveKeyBytes(password, salt, iterations);
    return constantTimeEqual(actualDk, expectedDk);
  } catch {
    return false;
  }
}
