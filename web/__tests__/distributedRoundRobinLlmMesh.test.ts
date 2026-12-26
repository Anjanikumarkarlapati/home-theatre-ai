import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearGeminiKeyCooldowns,
  nextDistributedRoundRobinOffset,
  resolveRoleKeyList,
} from "@/lib/server/geminiServer";
import { clearDistributedMemoryStore } from "@/lib/server/distributedStore";
import { clearNimKeyCooldowns, nimChatCompletion } from "@/lib/server/nimServer";

describe("Task 1.4: Distributed Multi-Key Round-Robin (Gemini + NVIDIA NIM)", () => {
  const saved = { ...process.env };

  beforeEach(() => {
    clearGeminiKeyCooldowns();
    clearNimKeyCooldowns();
    clearDistributedMemoryStore();
  });

  afterEach(() => {
    process.env = { ...saved };
    vi.restoreAllMocks();
  });

  it("merges GEMINI_API_KEYS with K1/K2/legacy without duplicates", () => {
    process.env.GEMINI_API_KEY_1 = "gem-key-1";
    process.env.GEMINI_API_KEY_2 = "gem-key-2";
    process.env.GEMINI_API_KEYS = "gem-key-2,gem-key-3,gem-key-4";
    process.env.GEMINI_API_KEY = "gem-key-1";

    expect(resolveRoleKeyList("interactive")).toEqual([
      "gem-key-1",
      "gem-key-2",
      "gem-key-3",
      "gem-key-4",
    ]);
    expect(resolveRoleKeyList("ranking")).toEqual([
      "gem-key-2",
      "gem-key-1",
      "gem-key-3",
      "gem-key-4",
    ]);
  });

  it("cycles round-robin offsets across pool size", async () => {
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.DATABASE_URL;
    const seen = [
      await nextDistributedRoundRobinOffset("gemini:test", 3),
      await nextDistributedRoundRobinOffset("gemini:test", 3),
      await nextDistributedRoundRobinOffset("gemini:test", 3),
      await nextDistributedRoundRobinOffset("gemini:test", 3),
    ];
    expect(new Set(seen.slice(0, 3)).size).toBe(3);
    expect(seen[3]).toBe(seen[0]);
  });

  it("rotates NVIDIA NIM requests across keys using distributed round-robin", async () => {
    process.env.NVIDIA_NIM_API_KEYS = "nim-k-a,nim-k-b";
    delete process.env.NVIDIA_NIM_API_KEY;
    delete process.env.UPSTASH_REDIS_REST_URL;
    delete process.env.UPSTASH_REDIS_REST_TOKEN;
    delete process.env.DATABASE_URL;

    const usedAuthHeaders: string[] = [];
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const hdrs = new Headers(init?.headers);
      usedAuthHeaders.push(hdrs.get("authorization") || "");
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const r1 = await nimChatCompletion({ system: "s", user: "u1", fetchImpl: fetchMock });
    const r2 = await nimChatCompletion({ system: "s", user: "u2", fetchImpl: fetchMock });
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(usedAuthHeaders.length).toBe(2);
    expect(usedAuthHeaders[0]).not.toBe(usedAuthHeaders[1]);
  });
});
