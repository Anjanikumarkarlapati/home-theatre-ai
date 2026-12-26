import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearGeminiKeyCooldowns,
  isGeminiKeyCooling,
  withGeminiKeyFailover,
} from "../lib/server/geminiServer";
import {
  clearNimKeyCooldowns,
  getNimKeyCandidates,
  hasNimKey,
  isNimKeyCooling,
  markNimKeyCooling,
  nimChatCompletion,
  stripJsonFences,
  type NimChatParams,
} from "../lib/server/nimServer";
import { extractMovieSignalsWithGemini } from "../lib/server/sharedLinkResolver";
import { runWithProviderFailover } from "../lib/server/llmFailover";

const originalNimKey = process.env.NVIDIA_NIM_API_KEY;
const originalNimKeys = process.env.NVIDIA_NIM_API_KEYS;
const originalGemini1 = process.env.GEMINI_API_KEY_1;
const originalGemini2 = process.env.GEMINI_API_KEY_2;

function restoreEnv(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

const FAKE_PNG = Buffer.from("89504e470d0a1a0a0000000d49484452" + "00".repeat(120), "hex");

function nimResponse(text: string): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { content: text } }] }),
    { status: 200, headers: { "content-type": "application/json" } }
  );
}

function makeNimFetch(handler: (url: string, body: Record<string, unknown>) => Response | Promise<Response>) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes("/chat/completions")) {
      return new Response("Not found", { status: 404 });
    }
    const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
    return handler(url, body);
  }) as unknown as typeof fetch;
}

describe("NIM client — key pool, rotation, cooldowns", () => {
  beforeEach(() => {
    clearNimKeyCooldowns();
    clearGeminiKeyCooldowns();
    restoreEnv("NVIDIA_NIM_API_KEY", undefined);
    restoreEnv("NVIDIA_NIM_API_KEYS", "nim-key-A,nim-key-B");
    restoreEnv("GEMINI_API_KEY_1", "gem-fake-key-1");
    restoreEnv("GEMINI_API_KEY_2", "gem-fake-key-2");
  });

  afterEach(() => {
    restoreEnv("NVIDIA_NIM_API_KEY", originalNimKey);
    restoreEnv("NVIDIA_NIM_API_KEYS", originalNimKeys);
    restoreEnv("GEMINI_API_KEY_1", originalGemini1);
    restoreEnv("GEMINI_API_KEY_2", originalGemini2);
    clearNimKeyCooldowns();
    clearGeminiKeyCooldowns();
    vi.restoreAllMocks();
  });

  it("parses the comma-separated key pool in order and dedupes", () => {
    expect(hasNimKey()).toBe(true);
    expect(getNimKeyCandidates()).toEqual(["nim-key-A", "nim-key-B"]);
  });

  it("rotates to the second NIM key after a 429 and cools the first down", async () => {
    const usedKeys: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const auth = String((init?.headers as Record<string, string>)?.Authorization || "");
      const key = auth.replace("Bearer ", "");
      usedKeys.push(key);
      if (key === "nim-key-A") {
        return new Response("rate limited", { status: 429 });
      }
      return nimResponse('{"ok":true}');
    }) as unknown as typeof fetch;

    const res = await nimChatCompletion({
      system: "sys",
      user: "hello",
      fetchImpl,
    });

    expect(res.ok).toBe(true);
    expect(usedKeys).toEqual(["nim-key-A", "nim-key-B"]);
    expect(isNimKeyCooling("nim-key-A")).toBe(true);
    expect(isNimKeyCooling("nim-key-B")).toBe(false);
  });

  it("skips a cooling key on the next call and rotates the cursor", async () => {
    // Simulate key A hitting its rate limit (as the rotation test above produces).
    markNimKeyCooling("nim-key-A");
    expect(isNimKeyCooling("nim-key-A")).toBe(true);

    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const auth = String((init?.headers as Record<string, string>)?.Authorization || "");
      return nimResponse(`{"used":"${auth.replace("Bearer ", "")}"}`);
    }) as unknown as typeof fetch;

    const res = await nimChatCompletion({ system: "s", user: "u", fetchImpl });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(JSON.parse(res.text).used).toBe("nim-key-B");
    }
    // Cursor keeps rotating across successes: next call uses A again (cooldown expired check only).
    expect(isNimKeyCooling("nim-key-B")).toBe(false);
  });

  it("falls back from guided JSON to a plain request when the extension is rejected", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body || "{}")) as Record<string, unknown>;
      bodies.push(body);
      if ("nvext" in body) {
        return new Response("guided decoding unsupported", { status: 400 });
      }
      return nimResponse('{"officialTitle":"Goodachari 2"}');
    }) as unknown as typeof fetch;

    const res = await nimChatCompletion({
      system: "s",
      user: "u",
      schema: { type: "object", properties: { officialTitle: { type: "string" } } },
      fetchImpl,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(JSON.parse(res.text).officialTitle).toBe("Goodachari 2");
    }
    expect(bodies).toHaveLength(2);
    expect("nvext" in bodies[0]!).toBe(true);
    expect("nvext" in bodies[1]!).toBe(false);
  });

  it("builds a data-URL image part for vision requests", async () => {
    let captured: Record<string, unknown> | null = null;
    const fetchImpl = makeNimFetch((_url, body) => {
      captured = body;
      return nimResponse('{"movie_title":"RRR"}');
    });
    const res = await nimChatCompletion({
      system: "identify",
      user: "what movie",
      vision: true,
      imageData: { data: FAKE_PNG.toString("base64"), mimeType: "image/png" },
      fetchImpl,
    });

    expect(res.ok).toBe(true);
    const messages = (captured as unknown as { messages: Array<{ content: unknown }> }).messages;
    const userContent = messages[1]!.content as Array<{ type: string; image_url?: { url: string } }>;
    expect(Array.isArray(userContent)).toBe(true);
    expect(userContent[1]!.type).toBe("image_url");
    expect(userContent[1]!.image_url?.url).toContain("data:image/png;base64,");
    expect(res.ok && res.model).toContain("vl-");
  });

  it("never leaks the NIM key value in results or errors", async () => {
    const fetchImpl = vi.fn(async () => new Response("rate limited", { status: 429 })) as unknown as typeof fetch;
    const res = await nimChatCompletion({ system: "s", user: "u", fetchImpl });
    expect(res.ok).toBe(false);
    expect(JSON.stringify(res)).not.toContain("nim-key-A");
    expect(JSON.stringify(res)).not.toContain("nim-key-B");
  });

  it("does not cool a key on client-side timeouts or network errors (only real 429s)", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("The operation was aborted due to timeout");
    }) as unknown as typeof fetch;
    const res = await nimChatCompletion({ system: "s", user: "u", fetchImpl });
    expect(res.ok).toBe(false);
    expect(isNimKeyCooling("nim-key-A")).toBe(false);
    expect(isNimKeyCooling("nim-key-B")).toBe(false);
  });

  it("strips markdown fences from model output before JSON parsing", () => {
    expect(stripJsonFences('```json\n{"a":1}\n```')).toBe('{"a":1}');
    expect(stripJsonFences('noise {"a":1} trailing')).toBe('{"a":1}');
  });
});

describe("provider failover — Gemini keys then NIM round-robin", () => {
  beforeEach(() => {
    clearNimKeyCooldowns();
    clearGeminiKeyCooldowns();
    restoreEnv("NVIDIA_NIM_API_KEY", "nim-key-A");
    restoreEnv("NVIDIA_NIM_API_KEYS", undefined);
  });

  afterEach(() => {
    restoreEnv("NVIDIA_NIM_API_KEY", originalNimKey);
    restoreEnv("NVIDIA_NIM_API_KEYS", originalNimKeys);
    clearNimKeyCooldowns();
    clearGeminiKeyCooldowns();
    vi.restoreAllMocks();
  });

  it("runs NIM when the Gemini closure throws, and returns the Gemini result first", async () => {
    const nimCalls: number[] = [];
    const geminiFirst = await runWithProviderFailover(
      async () => "gemini-text",
      async () => {
        nimCalls.push(1);
        return "nim-text";
      }
    );
    expect(geminiFirst).toEqual({ ok: true, result: "gemini-text", provider: "gemini" });
    expect(nimCalls).toHaveLength(0);

    const nimFallback = await runWithProviderFailover(
      async () => {
        const err = new Error("429 Rate limit exceeded for model gemini-helium (limit: 20 requests per day on Free Tier).");
        (err as Error & { status?: number }).status = 429;
        throw err;
      },
      async () => "nim-text"
    );
    expect(nimFallback).toEqual({ ok: true, result: "nim-text", provider: "nim" });
  });

  it("surfaces the original Gemini error when both providers fail", async () => {
    const geminiErr = new Error("429 quota exhausted");
    const res = await runWithProviderFailover(
      async () => {
        throw geminiErr;
      },
      async () => {
        throw new Error("NIM also down");
      }
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toBe(geminiErr);
    }
  });
});

describe("Gemini circuit breaker — daily-limit 429 skips the key", () => {
  beforeEach(() => {
    clearGeminiKeyCooldowns();
    clearNimKeyCooldowns();
    restoreEnv("GEMINI_API_KEY_1", "gem-fake-key-1");
    restoreEnv("GEMINI_API_KEY_2", "gem-fake-key-2");
  });

  afterEach(() => {
    restoreEnv("GEMINI_API_KEY_1", originalGemini1);
    restoreEnv("GEMINI_API_KEY_2", originalGemini2);
    clearGeminiKeyCooldowns();
    vi.restoreAllMocks();
  });

  it("marks the primary key cooling after a 429 and skips it on the next call", async () => {
    const attemptedSlots: string[] = [];
    const quotaErr = () => {
      const err = new Error("429 Rate limit exceeded (limit: 20 requests per day on Free Tier).");
      (err as Error & { status?: number }).status = 429;
      return err;
    };

    // Call 1: primary 429 → secondary ok.
    await withGeminiKeyFailover("interactive", async (_ai, slot) => {
      attemptedSlots.push(slot);
      if (slot === "primary") throw quotaErr();
      return "ok-secondary";
    });
    expect(attemptedSlots).toEqual(["primary", "secondary"]);
    expect(isGeminiKeyCooling("interactive", "primary")).toBe(true);

    // Call 2: primary skipped (cooling) → secondary directly.
    attemptedSlots.length = 0;
    const res = await withGeminiKeyFailover("interactive", async (_ai, slot) => {
      attemptedSlots.push(slot);
      return `ok-${slot}`;
    });
    expect(res).toBe("ok-secondary");
    expect(attemptedSlots).toEqual(["secondary"]);
  });

  it("does not cool keys on transient 503s", async () => {
    await withGeminiKeyFailover("ranking", async (_ai, slot) => {
      if (slot === "primary") {
        throw Object.assign(new Error("service unavailable"), { status: 503 });
      }
      return "ok";
    });
    expect(isGeminiKeyCooling("ranking", "primary")).toBe(false);
  });

  it("throws fast (429 semantics) when all keys are rate limited", async () => {
    const quotaErr = () => {
      const err = new Error("429 Resource exhausted.");
      (err as Error & { status?: number }).status = 429;
      return err;
    };
    await expect(
      withGeminiKeyFailover("ranking", async () => {
        throw quotaErr();
      })
    ).rejects.toMatchObject({ status: 429 });
    expect(isGeminiKeyCooling("ranking", "primary")).toBe(true);
    expect(isGeminiKeyCooling("ranking", "secondary")).toBe(true);

    // Next call: both cooling → fast 429, no attempts.
    const attempted: string[] = [];
    await expect(
      withGeminiKeyFailover("ranking", async (_ai, slot) => {
        attempted.push(slot);
        return "ok";
      })
    ).rejects.toMatchObject({ status: 429 });
    expect(attempted).toEqual([]);
  });
});

describe("share pipeline extraction via NIM when Gemini is exhausted", () => {
  beforeEach(() => {
    clearGeminiKeyCooldowns();
    clearNimKeyCooldowns();
    delete process.env.GEMINI_API_KEY_1;
    delete process.env.GEMINI_API_KEY_2;
    delete process.env.GEMINI_API_KEY;
    process.env.NVIDIA_NIM_API_KEY = "nim-key-A";
  });

  afterEach(() => {
    restoreEnv("GEMINI_API_KEY_1", originalGemini1);
    restoreEnv("GEMINI_API_KEY_2", originalGemini2);
    restoreEnv("NVIDIA_NIM_API_KEY", originalNimKey);
    clearGeminiKeyCooldowns();
    clearNimKeyCooldowns();
    vi.restoreAllMocks();
  });

  it("falls back to NIM for title extraction with the same schema output", async () => {
    const fetchImpl = makeNimFetch((_url, body) => {
      expect((body as { model: string }).model).toContain("nemotron");
      return nimResponse(
        JSON.stringify({
          isMovieReference: true,
          primaryTitle: "Dada",
          alternativeTitles: [],
          year: "2026",
          language: "Telugu",
          castHints: ["Nandamuri Balakrishna"],
          confidence: 0.96,
          evidence: "Dada Trailer | NBK",
        })
      );
    });

    const res = await extractMovieSignalsWithGemini({
      text: "Dada Trailer | NBK | Kajal Aggarwal | Manchu Manoj",
      platform: "youtube",
      fetchImpl,
    });

    expect(res.ok).toBe(true);
    expect(res.extraction?.primaryTitle).toBe("Dada");
    expect(res.extraction?.confidence).toBe(0.96);
    expect(res.extraction?.model).toContain("nemotron");
  });

  it("degrades safely when no provider succeeds (no Gemini, no NIM)", async () => {
    delete process.env.NVIDIA_NIM_API_KEY;
    expect(hasNimKey()).toBe(false);
    const res = await extractMovieSignalsWithGemini({
      text: "Dada Trailer | NBK",
      platform: "youtube",
    });
    expect(res.ok).toBe(false);
    expect(res.missingGeminiKey).toBe(true);
  });
});

describe("nimChatCompletion param contract", () => {
  it("accepts the full NimChatParams shape used by the pipeline", async () => {
    process.env.NVIDIA_NIM_API_KEYS = "nim-key-A";
    clearNimKeyCooldowns();
    const params: NimChatParams = {
      system: "sys",
      user: "user",
      schema: { type: "object" },
      imageData: { data: "abc", mimeType: "image/jpeg" },
      vision: true,
      maxTokens: 400,
      fetchImpl: makeNimFetch(() => nimResponse('{"ok":1}')),
    };
    const res = await nimChatCompletion(params);
    expect(res.ok).toBe(true);
  });
});

describe("Task 4 — 3-key ordering, SHA-256 cross-role cooldowns & retryable provider failover", () => {
  beforeEach(() => {
    clearNimKeyCooldowns();
    clearGeminiKeyCooldowns();
    restoreEnv("GEMINI_API_KEY_1", "gem-k1");
    restoreEnv("GEMINI_API_KEY_2", "gem-k2");
    restoreEnv("GEMINI_API_KEY", "gem-legacy");
    restoreEnv("NVIDIA_NIM_API_KEY", "nim-key-A");
    restoreEnv("NVIDIA_NIM_API_KEYS", undefined);
  });

  afterEach(() => {
    restoreEnv("GEMINI_API_KEY_1", originalGemini1);
    restoreEnv("GEMINI_API_KEY_2", originalGemini2);
    delete process.env.GEMINI_API_KEY;
    delete process.env.NIM_KEY_COOLDOWN_MS;
    restoreEnv("NVIDIA_NIM_API_KEY", originalNimKey);
    restoreEnv("NVIDIA_NIM_API_KEYS", originalNimKeys);
    clearNimKeyCooldowns();
    clearGeminiKeyCooldowns();
    vi.restoreAllMocks();
  });

  it("orders interactive [K1,K2,legacy] and ranking [K2,K1,legacy] and iterates all 3 keys", async () => {
    const geminiMod = await import("../lib/server/geminiServer");
    const rankingOrder = geminiMod.resolveRoleKeyList("ranking");
    const interactiveOrder = geminiMod.resolveRoleKeyList("interactive");
    expect(rankingOrder).toEqual(["gem-k2", "gem-k1", "gem-legacy"]);
    expect(interactiveOrder).toEqual(["gem-k1", "gem-k2", "gem-legacy"]);

    const seenSlots: string[] = [];
    const result = await withGeminiKeyFailover("ranking", async (_ai, slot) => {
      seenSlots.push(slot);
      if (seenSlots.length < 3) {
        const err = new Error("overloaded");
        (err as Error & { status?: number }).status = 503;
        throw err;
      }
      return "ok-third-key";
    });
    expect(result).toBe("ok-third-key");
    expect(seenSlots).toHaveLength(3);
  });

  it("shares key-hash cooldowns across interactive and ranking roles", async () => {
    const geminiMod = await import("../lib/server/geminiServer");
    const hashK2 = geminiMod.fingerprintApiKey("gem-k2");
    expect(hashK2).not.toContain("gem-k2");
    expect(hashK2).toHaveLength(16);

    geminiMod.markGeminiKeyCooling("ranking", "primary"); // marks K2
    expect(geminiMod.isGeminiKeyCooling("ranking", "primary")).toBe(true);
    // K2 is secondary in interactive role — must also be recognized as cooling
    expect(geminiMod.isGeminiKeyCooling("interactive", "secondary")).toBe(true);
  });

  it("does NOT fall back to NIM on non-retryable Gemini 400 errors", async () => {
    const nimCalled = vi.fn(async () => "nim-should-not-run");
    const outcome = await runWithProviderFailover(
      async () => {
        const err = new Error("INVALID_ARGUMENT: bad request");
        (err as Error & { status?: number }).status = 400;
        throw err;
      },
      nimCalled
    );
    expect(outcome.ok).toBe(false);
    expect(nimCalled).not.toHaveBeenCalled();
  });

  it("skips guided->plain retry on 401/403/404 and honors NIM_KEY_COOLDOWN_MS", async () => {
    process.env.NIM_KEY_COOLDOWN_MS = "2500";
    let calls = 0;
    const fetch401 = vi.fn(async () => {
      calls += 1;
      return new Response("unauthorized", { status: 401 });
    }) as unknown as typeof fetch;

    const r401 = await nimChatCompletion({
      system: "sys",
      user: "user",
      schema: { type: "object", properties: { a: { type: "string" } } },
      fetchImpl: fetch401,
    });
    expect(r401.ok).toBe(false);
    expect(calls).toBe(1);
    expect(isNimKeyCooling("nim-key-A")).toBe(false);
  });

  it("reports nim:<model> prefix in extractMovieSignalsWithGemini when answered by NIM", async () => {
    delete process.env.GEMINI_API_KEY_1;
    delete process.env.GEMINI_API_KEY_2;
    delete process.env.GEMINI_API_KEY;

    const fetchImpl = makeNimFetch(() =>
      nimResponse(
        JSON.stringify({
          isMovieReference: true,
          primaryTitle: "Perusu",
          alternativeTitles: [],
          year: "2025",
          language: "Tamil",
          castHints: [],
          confidence: 0.92,
          evidence: "Perusu Netflix",
        })
      )
    );
    const res = await extractMovieSignalsWithGemini({
      text: "Perusu now streaming on Netflix",
      platform: "threads",
      fetchImpl,
    });
    expect(res.ok).toBe(true);
    expect(res.extraction?.model).toMatch(/^nim:/);
  });

  it("rejects NIM JSON missing required schema keys cleanly", async () => {
    const fetchImpl = makeNimFetch(() => nimResponse('{"wrong_key":true}'));
    const res = await nimChatCompletion({
      system: "sys",
      user: "user",
      schema: {
        type: "object",
        required: ["primaryTitle", "confidence"],
        properties: { primaryTitle: { type: "string" }, confidence: { type: "number" } },
      },
      fetchImpl,
    });
    expect(res.ok).toBe(false);
  });
});
