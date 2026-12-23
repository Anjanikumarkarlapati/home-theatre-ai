import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  parseConversationalIntent,
  streamConversationalReply,
  synthesizeConversationalReply,
  transcribeConversationalAudio,
} from "@/lib/apiClient";

const ORIGINAL_FETCH = globalThis.fetch;
const ORIGINAL_API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL;

beforeEach(() => {
  process.env.NEXT_PUBLIC_API_BASE_URL = "https://api.example.test";
});

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  if (ORIGINAL_API_BASE === undefined) {
    delete process.env.NEXT_PUBLIC_API_BASE_URL;
  } else {
    process.env.NEXT_PUBLIC_API_BASE_URL = ORIGINAL_API_BASE;
  }
  vi.restoreAllMocks();
});

describe("NLP API client helpers", () => {
  it("parseConversationalIntent posts payload to /api/v1/nlp/nlu", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ intent: "search", languages: ["te"], ottPlatforms: ["netflix"] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    );
    globalThis.fetch = fetchMock as typeof fetch;

    const result = await parseConversationalIntent({
      query: "telugu thrillers on netflix",
      previous: {},
      turns: [],
    });

    expect(result).toEqual({ intent: "search", languages: ["te"], ottPlatforms: ["netflix"] });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/api/v1/nlp/nlu");
    expect(init?.method).toBe("POST");
  });

  it("streamConversationalReply streams SSE text chunks and ignores malformed frames", async () => {
    const encoder = new TextEncoder();
    const sseBody = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"text":"Hello "}\n\n'));
        controller.enqueue(encoder.encode("data: not-json\n\n"));
        controller.enqueue(encoder.encode('data: {"text":"world"}\n\n'));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(sseBody, { status: 200, headers: { "Content-Type": "text/event-stream" } })
    ) as typeof fetch;

    const chunks: string[] = [];
    await streamConversationalReply(
      { query: "good thrillers", constraints: {}, results: [] },
      (text) => chunks.push(text)
    );

    expect(chunks.join("")).toBe("Hello world");
  });

  it("transcribeConversationalAudio posts audio payload and returns transcript", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ transcript: "RRR on Netflix" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    ) as typeof fetch;

    const res = await transcribeConversationalAudio({
      mime_type: "audio/webm",
      audio_base64: "AAAA",
      language: "te",
      duration_ms: 1200,
    });

    expect(res).toEqual({ transcript: "RRR on Netflix" });
  });

  it("synthesizeConversationalReply returns audio blob from /api/v1/nlp/tts", async () => {
    const audioBytes = new Uint8Array([82, 73, 70, 70]);
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(audioBytes, { status: 200, headers: { "Content-Type": "audio/wav" } })
    ) as typeof fetch;

    const blob = await synthesizeConversationalReply("Here are two Telugu thrillers.");
    expect(blob.size).toBe(4);
  });
});
