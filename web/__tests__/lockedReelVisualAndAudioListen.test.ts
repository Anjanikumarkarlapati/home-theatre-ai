import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearShortcodeCache,
  resolveAudioListenServer,
  resolveSharedLinkServer,
} from "@/lib/server/sharedLinkResolver";
import {
  enhanceThumbnailForVision,
  probeImageDimensions,
  searchNeonVisualStills,
} from "@/lib/server/visualStillIndex";

function makeTinyPngBuffer(width = 640, height = 360): Buffer {
  // Minimal valid PNG signature + IHDR chunk (>=100 bytes) for dimension probing & restoration test
  const buf = Buffer.alloc(128, 0);
  buf[0] = 0x89;
  buf[1] = 0x50;
  buf[2] = 0x4e;
  buf[3] = 0x47;
  buf[4] = 0x0d;
  buf[5] = 0x0a;
  buf[6] = 0x1a;
  buf[7] = 0x0a;
  buf.writeUInt32BE(13, 8);
  buf.write("IHDR", 12, "ascii");
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  return buf;
}

describe("Locked/Dark Reel Visual Still Index, Open-Web Mirror Grounding & One-Tap Audio Listen", () => {
  afterEach(() => {
    clearShortcodeCache();
    vi.restoreAllMocks();
  });

  it("probes PNG dimensions and runs optional low-light restoration + de-occlusion crop variants", async () => {
    const png = makeTinyPngBuffer(720, 1280);
    expect(probeImageDimensions(png)).toEqual({ width: 720, height: 1280 });

    const fakeRestored = Buffer.alloc(150, 0xaa);
    const fakeCrop = Buffer.alloc(140, 0xbb);
    const sharpMock = () => ({
      metadata: async () => ({ width: 720, height: 1280 }),
      stats: async () => ({ channels: [{ mean: 35 }, { mean: 30 }, { mean: 28 }] }),
      gamma: () => ({
        modulate: () => ({
          jpeg: () => ({ toBuffer: async () => fakeRestored }),
        }),
      }),
      modulate: () => ({ jpeg: () => ({ toBuffer: async () => fakeRestored }) }),
      linear: () => ({ jpeg: () => ({ toBuffer: async () => fakeRestored }) }),
      extract: () => ({ jpeg: () => ({ toBuffer: async () => fakeCrop }) }),
      jpeg: () => ({ toBuffer: async () => fakeRestored }),
    });

    const enhanced = await enhanceThumbnailForVision(png, "image/png", {
      sharpFactory: sharpMock,
    });
    expect(enhanced.isLikelyLowLight).toBe(true);
    expect(enhanced.variants.map((v) => v.label)).toEqual([
      "restored_low_light",
      "deoccluded_crop",
    ]);
  });

  it("queries Neon pgvector visual still index safely with normalized 768-d halfvec", async () => {
    const vec768 = Array.from({ length: 768 }, (_, i) => (i === 0 ? 1 : 0));
    const sqlRunner = vi.fn(async () => [
      {
        tmdb_id: 579974,
        asset_kind: "backdrop",
        cos_sim: 0.84,
        title: "RRR",
        year: 2022,
        original_language: "te",
      },
    ]);

    const hits = await searchNeonVisualStills({
      imageBase64: makeTinyPngBuffer().toString("base64"),
      mimeType: "image/png",
      sqlRunner,
      imageEmbedFn: async () => vec768,
    });

    expect(sqlRunner).toHaveBeenCalledTimes(1);
    expect(hits).toHaveLength(1);
    expect(hits[0].tmdbId).toBe(579974);
    expect(hits[0].title).toBe("RRR");
    expect(hits[0].similarity).toBeCloseTo(0.84, 2);
  });

  it("enforces strict single-signal confirm gate when dark Reel matches ONLY via Visual Still Index", async () => {
    const thumbBytes = Buffer.alloc(160, 0x11);
    thumbBytes[0] = 0xff;
    thumbBytes[1] = 0xd8;

    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("instagram.com/reel/DhZLpuCtvDm")) {
        const html = `<html><head>
          <meta property="og:title" content="Spam promo #bigboss20 #viral" />
          <meta property="og:image" content="https://scontent.cdninstagram.com/dark_thumb.jpg" />
        </head></html>`;
        return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
      }
      if (url.includes("dark_thumb.jpg")) {
        return new Response(thumbBytes, { status: 200, headers: { "content-type": "image/jpeg" } });
      }
      return new Response("", { status: 404 });
    };

    const aiClient = {
      interactions: {
        create: vi.fn(async (payload: Record<string, unknown>) => {
          // Caption classification rejects spam; Vision cannot read dark frame
          if (String(payload.input).includes("Spam promo")) {
            return {
              output_text: JSON.stringify({
                isMovieReference: false,
                primaryTitle: "",
                alternativeTitles: [],
                year: "",
                language: "",
                castHints: [],
                confidence: 0.92,
                evidence: "Promotional spam hashtags",
              }),
            };
          }
          return {
            output_text: JSON.stringify({
              movie_title: "",
              year: "",
              language: "",
              actors: [],
              confidence: 0.1,
              evidence: "Frame is too dark",
              evidence_type: "none",
            }),
          };
        }),
      },
    };

    const vec768 = Array.from({ length: 768 }, (_, i) => (i === 1 ? 1 : 0));
    const sqlRunner = vi.fn(async (q: string) => {
      if (q.includes("catalog_visual_embeddings")) {
        return [
          {
            tmdb_id: 777001,
            asset_kind: "still",
            cos_sim: 0.81,
            title: "Salaar: Part 1 - Ceasefire",
            year: 2023,
            original_language: "te",
          },
        ];
      }
      return [];
    });

    const res = await resolveSharedLinkServer({
      url: "https://www.instagram.com/reel/DhZLpuCtvDm/",
      userText: "",
      fetchImpl: fakeFetch,
      aiClient,
      sqlRunner,
      imageEmbedFn: async () => vec768,
      bypassCache: true,
    });

    expect(res.ok).toBe(true);
    expect(res.source).toBe("visual_still_index");
    expect(res.vision?.movie_title).toBe("Salaar: Part 1 - Ceasefire");
    // Strict anti-wrong-auto-add gate: single-signal visual hit MUST require user confirmation and cap <= 0.72
    expect(res.requiresConfirmation).toBe(true);
    expect(res.vision?.confidence).toBeLessThanOrEqual(0.72);
  });

  it("identifies Telugu/Hindi/English dialogue or song via one-tap Audio Listen with strict gating", async () => {
    const fakeAudioB64 = Buffer.alloc(600, 0x42).toString("base64");
    const audioAiClient = {
      interactions: {
        create: vi.fn(async () => ({
          output_text: "Pushpa ante flower anukuntiva fire-u",
        })),
      },
    };
    const aiClient = {
      interactions: {
        create: vi.fn(async () => ({
          output_text: JSON.stringify({
            movie_title: "Pushpa: The Rise",
            year: "2021",
            language: "Telugu",
            actors: ["Allu Arjun"],
            confidence: 0.93,
            evidence: "Iconic Telugu dialogue from Pushpa: The Rise",
            evidence_type: "dialogue_or_song",
            dialogue_or_song_clues: "Pushpa ante flower anukuntiva fire-u",
          }),
        })),
      },
    };
    const sqlRunner = vi.fn(async (q: string) => {
      if (q.includes("ts_rank_cd")) {
        return [{ tmdb_id: 690957, lex_score: 0.95 }];
      }
      if (q.includes("ANY($1::int[])")) {
        return [
          {
            tmdb_id: 690957,
            title: "Pushpa: The Rise",
            year: 2021,
            original_language: "te",
            lang_code: "te",
            cast_text: "Allu Arjun, Rashmika Mandanna",
            director_text: "Sukumar",
          },
        ];
      }
      return [];
    });

    const res = await resolveAudioListenServer({
      audioBase64: fakeAudioB64,
      audioMimeType: "audio/webm",
      aiClient,
      audioAiClient,
      sqlRunner,
      embedFn: null,
    });

    expect(res.ok).toBe(true);
    expect(res.mode).toBe("vision");
    expect(res.source).toBe("gemini_audio_listen");
    expect(res.audioTranscript).toContain("Pushpa");
    expect(res.vision?.movie_title).toBe("Pushpa: The Rise");
    expect(res.hybridRagHits?.[0]?.title).toBe("Pushpa: The Rise");
    expect(res.requiresConfirmation).toBeUndefined(); // Corroborated by high-confidence dialogue + Hybrid RAG!
  });

  it("rejects invalid MIME or oversized (>2 MB) Audio Listen payloads cleanly", async () => {
    const badMime = await resolveAudioListenServer({
      audioBase64: Buffer.alloc(300, 0x11).toString("base64"),
      audioMimeType: "application/octet-stream",
    });
    expect(badMime.ok).toBe(false);

    const tooBig = await resolveAudioListenServer({
      audioBase64: Buffer.alloc(2 * 1024 * 1024 + 50, 0x11).toString("base64"),
      audioMimeType: "audio/webm",
    });
    expect(tooBig.ok).toBe(false);
    expect(tooBig.reason).toContain("2 MB");
  });
});
