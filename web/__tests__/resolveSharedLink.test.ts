import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTO_ADD_THRESHOLD,
  CONFIRM_THRESHOLD,
  combineResolutionConfidence,
  extractAndValidateSharePayload,
  resolveVisionExtractionToCatalog,
  type VisionMovieExtraction,
} from "../lib/shareMatcher";
import {
  buildMeaningfulTextSignals,
  clearRateLimitBuckets,
  clearShortcodeCache,
  extractShareShortcode,
  extractStructuredMetadataFromHtml,
  extractTextFromOEmbedHtml,
  fetchPlatformOEmbed,
  fetchWithSafeRedirects,
  hasStrongTextSignal,
  isAllowedShareTargetUrl,
  isAllowedThumbnailUrl,
  parseOpenGraphTags,
  resolveScreenshotServer,
  resolveSharedLinkServer,
  validateBase64Image,
  type GeminiInteractionsClientLike,
} from "../lib/server/sharedLinkResolver";
import type { Movie } from "../lib/types";

function makeMovie(overrides: Partial<Movie> & { id: number; title: string }): Movie {
  return {
    year: "2024",
    is_released: true,
    score: "8.2",
    bayesian_quality: 8.1,
    lang_code: "te",
    original_language: "te",
    audio_languages: ["te"],
    is_dubbed: false,
    genres: ["Action", "Drama"],
    moods: ["Exciting"],
    categories: ["Popular"],
    platforms: ["Netflix"],
    director: "S. S. Rajamouli",
    cast: "N. T. Rama Rao Jr., Ram Charan, Alia Bhatt",
    overview: "A gripping drama.",
    poster_url: "",
    actions: [],
    social: {},
    classifier: {},
    ...overrides,
  };
}

const SAMPLE_CATALOG: Movie[] = [
  makeMovie({
    id: 101,
    title: "Kalki 2898 AD",
    year: "2024",
    director: "Nag Ashwin",
    cast: "Prabhas, Deepika Padukone, Amitabh Bachchan, Kamal Haasan",
    genres: ["Sci-Fi", "Action"],
  }),
  makeMovie({
    id: 102,
    title: "RRR",
    year: "2022",
    director: "S. S. Rajamouli",
    cast: "N. T. Rama Rao Jr., Ram Charan, Alia Bhatt",
    genres: ["Action", "Drama"],
  }),
  makeMovie({
    id: 103,
    title: "Manjummel Boys",
    year: "2024",
    lang_code: "te",
    original_language: "ml",
    audio_languages: ["ml", "te"],
    is_dubbed: true,
    director: "Chidambaram",
    cast: "Soubin Shahir, Sreenath Bhasi",
    genres: ["Thriller", "Adventure"],
  }),
  makeMovie({
    id: 104,
    title: "Hi Nanna",
    year: "2023",
    director: "Shouryuv",
    cast: "Nani, Mrunal Thakur",
    genres: ["Drama", "Romance"],
  }),
];

// Minimal valid >100 byte base64 payload for image tests
const VALID_FAKE_PNG_BASE64 = Buffer.from(
  "89504e470d0a1a0a0000000d49484452" + "00".repeat(120),
  "hex"
).toString("base64");

describe("sharedLinkResolver — OpenGraph & oEmbed parsing", () => {
  it("parses Instagram og:image-only HTML and strips generic Instagram title boilerplate", () => {
    const html = `
      <!doctype html>
      <html>
        <head>
          <title>Instagram</title>
          <meta property="og:site_name" content="Instagram" />
          <meta property="og:type" content="video.other" />
          <meta property="og:url" content="https://www.instagram.com/cinephile_hyd/reel/C8xYzAb1234/" />
          <meta content="https://scontent-bom2-1.cdninstagram.com/v/t51.29350-15/poster_thumb.jpg?stp=dst-jpg&amp;oe=6699" property="og:image" />
          <meta property="og:title" content="Instagram" />
        </head>
        <body></body>
      </html>
    `;
    const og = parseOpenGraphTags(html);
    expect(og.title).toBe("");
    expect(og.pageTitle).toBe("");
    expect(og.description).toBe("");
    expect(og.siteName).toBe("Instagram");
    expect(og.type).toBe("video.other");
    expect(og.url).toBe("https://www.instagram.com/cinephile_hyd/reel/C8xYzAb1234/");
    expect(og.image).toBe(
      "https://scontent-bom2-1.cdninstagram.com/v/t51.29350-15/poster_thumb.jpg?stp=dst-jpg&oe=6699"
    );

    const textSignals = buildMeaningfulTextSignals(og, null, "instagram");
    expect(textSignals).toBe("");
  });

  it("parses og:title, reversed attributes, HTML entities, and <title> fallback", () => {
    const html = `
      <html>
        <head>
          <title>Kalki 2898 AD &#8212; Official Trailer - YouTube</title>
          <meta content="Kalki 2898 AD &amp; Prabhas Trailer" property="og:title" />
          <meta name="description" content="Watch Nag Ashwin&#39;s sci-fi epic starring Prabhas &amp; Deepika." />
        </head>
      </html>
    `;
    const og = parseOpenGraphTags(html);
    expect(og.title).toBe("Kalki 2898 AD & Prabhas Trailer");
    expect(og.description).toBe("Watch Nag Ashwin's sci-fi epic starring Prabhas & Deepika.");
    expect(og.pageTitle).toBe("Kalki 2898 AD — Official Trailer - YouTube");
  });

  it("extracts clean tweet text from X/Twitter oEmbed blockquote HTML", () => {
    const blockquote = `
      <blockquote class="twitter-tweet">
        <p lang="en" dir="ltr">Just watched Manjummel Boys (2024) in Telugu — best survival thriller of the year! <a href="https://t.co/xyz123">pic.twitter.com/xyz123</a></p>
        &mdash; Movie Buff (@moviebuff) <a href="https://twitter.com/moviebuff/status/12345">March 10, 2024</a>
      </blockquote>
      <script async src="https://platform.twitter.com/widgets.js"></script>
    `;
    const text = extractTextFromOEmbedHtml(blockquote);
    expect(text).toContain("Just watched Manjummel Boys (2024) in Telugu");
    expect(text).not.toContain("<script");
    expect(text).not.toContain("t.co");
  });

  it("skips oEmbed for Instagram and parses YouTube oEmbed JSON", async () => {
    const igResult = await fetchPlatformOEmbed(
      "https://www.instagram.com/reel/C8xYzAb1234/",
      "instagram"
    );
    expect(igResult).toBeNull();

    const mockFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          title: "Hi Nanna Official Trailer | Nani, Mrunal Thakur",
          author_name: "Vyra Entertainments",
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const ytResult = await fetchPlatformOEmbed(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      "youtube",
      mockFetch
    );
    expect(ytResult).toEqual({
      platform: "youtube",
      title: "Hi Nanna Official Trailer | Nani, Mrunal Thakur",
      authorName: "Vyra Entertainments",
      text: "Hi Nanna Official Trailer | Nani, Mrunal Thakur",
    });
  });
});

describe("sharedLinkResolver — SSRF allowlists & safe redirects", () => {
  it("enforces strict HTTPS allowlists for share target URLs and thumbnail CDNs", () => {
    expect(isAllowedShareTargetUrl("https://www.instagram.com/reel/C8xYzAb1234/")).toBe(true);
    expect(isAllowedShareTargetUrl("https://x.com/user/status/123456789")).toBe(true);
    expect(isAllowedShareTargetUrl("https://youtu.be/abcDEF12345")).toBe(true);

    // Blocked schemes, credentials, internal hosts, arbitrary domains
    expect(isAllowedShareTargetUrl("http://www.instagram.com/reel/abc/")).toBe(false);
    expect(isAllowedShareTargetUrl("https://user:pass@www.instagram.com/reel/abc/")).toBe(false);
    expect(isAllowedShareTargetUrl("https://169.254.169.254/latest/meta-data/")).toBe(false);
    expect(isAllowedShareTargetUrl("https://127.0.0.1/admin")).toBe(false);
    expect(isAllowedShareTargetUrl("https://evil.example.com/instagram.com")).toBe(false);

    // Thumbnail CDN allowlist
    expect(isAllowedThumbnailUrl("https://scontent.cdninstagram.com/v/thumb.jpg")).toBe(true);
    expect(isAllowedThumbnailUrl("https://scontent-maa2-1.xx.fbcdn.net/v/thumb.jpg")).toBe(true);
    expect(isAllowedThumbnailUrl("https://i.ytimg.com/vi/abc12345678/hqdefault.jpg")).toBe(true);
    expect(isAllowedThumbnailUrl("https://pbs.twimg.com/media/abc.jpg")).toBe(true);
    expect(isAllowedThumbnailUrl("https://evil.example.com/poster.jpg")).toBe(false);
    expect(isAllowedThumbnailUrl("http://scontent.cdninstagram.com/v/thumb.jpg")).toBe(false);
  });

  it("blocks redirects to non-allowlisted domains", async () => {
    const mockFetch = vi.fn(async () => {
      return new Response(null, {
        status: 302,
        headers: { location: "https://evil.example.com/steal" },
      });
    }) as unknown as typeof fetch;

    await expect(
      fetchWithSafeRedirects(
        "https://www.instagram.com/reel/C8xYzAb1234/",
        isAllowedShareTargetUrl,
        { fetchImpl: mockFetch }
      )
    ).rejects.toThrow(/non-allowlisted/i);
  });

  it("extracts canonical shortcodes across Instagram, YouTube, and X", () => {
    expect(extractShareShortcode("https://www.instagram.com/reel/C8xYzAb1234/?igsh=abc")).toBe(
      "ig:C8xYzAb1234"
    );
    expect(extractShareShortcode("https://youtu.be/dQw4w9WgXcQ?t=12")).toBe("yt:dQw4w9WgXcQ");
    expect(extractShareShortcode("https://www.youtube.com/shorts/abcDEF12345")).toBe(
      "yt:abcDEF12345"
    );
    expect(extractShareShortcode("https://x.com/filmcritic/status/1823456789012345")).toBe(
      "x:1823456789012345"
    );
  });
});

describe("combineResolutionConfidence & resolveVisionExtractionToCatalog", () => {
  const bareReelPayload = extractAndValidateSharePayload({
    url: "https://www.instagram.com/reel/C8xYzAb1234/",
  });

  it("auto-adds ONLY when both vision and catalog confidence are strong", () => {
    const strong = combineResolutionConfidence({
      visionConfidence: 0.92,
      catalogConfidence: 0.94,
      hasYearMatch: true,
      hasActorMatch: true,
    });
    expect(strong).toBeGreaterThanOrEqual(AUTO_ADD_THRESHOLD);

    // Medium vision (0.62) must stay in confirm tier even if catalog title matches 0.95
    const medium = combineResolutionConfidence({
      visionConfidence: 0.62,
      catalogConfidence: 0.95,
      hasYearMatch: true,
    });
    expect(medium).toBeGreaterThanOrEqual(CONFIRM_THRESHOLD);
    expect(medium).toBeLessThan(AUTO_ADD_THRESHOLD);

    // Weak vision stays in pending tier
    const weak = combineResolutionConfidence({
      visionConfidence: 0.25,
      catalogConfidence: 0.9,
    });
    expect(weak).toBeLessThan(CONFIRM_THRESHOLD);
  });

  it("routes high-confidence Gemini vision extraction to auto_add, medium to confirm, and empty/low to pending", () => {
    const highVision: VisionMovieExtraction = {
      movie_title: "Kalki 2898 AD",
      year: "2024",
      language: "Telugu",
      actors: ["Prabhas", "Deepika Padukone"],
      confidence: 0.91,
      evidence: "Poster title 'KALKI 2898 AD' clearly visible with Prabhas",
    };
    const highRes = resolveVisionExtractionToCatalog(highVision, bareReelPayload, SAMPLE_CATALOG, {
      sourceLabel: "Thumbnail vision",
    });
    expect(highRes.tier).toBe("auto_add");
    expect(highRes.topMatch?.movie.id).toBe(101);
    expect(highRes.bestConfidence).toBeGreaterThanOrEqual(AUTO_ADD_THRESHOLD);

    const mediumVision: VisionMovieExtraction = {
      movie_title: "Hi Nanna",
      year: "",
      language: "Telugu",
      actors: [],
      confidence: 0.62,
      evidence: "Resembles a scene with Nani",
    };
    const mediumRes = resolveVisionExtractionToCatalog(
      mediumVision,
      bareReelPayload,
      SAMPLE_CATALOG,
      { sourceLabel: "Thumbnail vision" }
    );
    expect(mediumRes.tier).toBe("confirm");
    expect(mediumRes.candidates[0]?.movie.id).toBe(104);
    expect(mediumRes.bestConfidence).toBeLessThan(AUTO_ADD_THRESHOLD);

    const nonMovieVision: VisionMovieExtraction = {
      movie_title: "",
      year: "",
      language: "",
      actors: [],
      confidence: 0,
      evidence: "Cooking recipe reel with no movie poster or scene",
    };
    const pendingRes = resolveVisionExtractionToCatalog(
      nonMovieVision,
      bareReelPayload,
      SAMPLE_CATALOG
    );
    expect(pendingRes.tier).toBe("pending");
    expect(pendingRes.candidates).toHaveLength(0);
  });
});

describe("resolveSharedLinkServer & resolveScreenshotServer — mocked Gemini Vision & graceful degradation", () => {
  const originalGeminiKey = process.env.GEMINI_API_KEY;
  const originalTmdbKey = process.env.TMDB_API_KEY;

  beforeEach(() => {
    clearShortcodeCache();
    clearRateLimitBuckets();
    delete process.env.TMDB_API_KEY;
  });

  afterEach(() => {
    if (originalGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalGeminiKey;
    if (originalTmdbKey === undefined) delete process.env.TMDB_API_KEY;
    else process.env.TMDB_API_KEY = originalTmdbKey;
  });

  it("resolves an Instagram og:image-only Reel via mocked Gemini Vision and caches metadata only (no image)", async () => {
    const igHtml = `
      <html><head>
        <title>Instagram</title>
        <meta property="og:site_name" content="Instagram" />
        <meta property="og:url" content="https://www.instagram.com/reel/KalkiReel99/" />
        <meta property="og:image" content="https://scontent.cdninstagram.com/v/kalki_thumb.jpg" />
      </head></html>
    `;
    const fakeJpegBytes = Uint8Array.from(Buffer.from(VALID_FAKE_PNG_BASE64, "base64"));

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("instagram.com/reel/KalkiReel99")) {
        return new Response(igHtml, { status: 200, headers: { "content-type": "text/html" } });
      }
      if (url.includes("scontent.cdninstagram.com")) {
        return new Response(fakeJpegBytes, {
          status: 200,
          headers: { "content-type": "image/jpeg" },
        });
      }
      return new Response("Not found", { status: 404 });
    }) as unknown as typeof fetch;

    const createSpy = vi.fn(
      async (_params: Record<string, unknown>) => ({
        output_text: JSON.stringify({
          movie_title: "Kalki 2898 AD",
          year: "2024",
          language: "Telugu",
          actors: ["Prabhas", "Amitabh Bachchan"],
          confidence: 0.93,
          evidence: "Poster text 'KALKI 2898 AD' in thumbnail",
        }),
      })
    );
    const mockAi: GeminiInteractionsClientLike = {
      interactions: { create: createSpy },
    };

    const first = await resolveSharedLinkServer({
      url: "https://www.instagram.com/reel/KalkiReel99/",
      fetchImpl: mockFetch,
      aiClient: mockAi,
    });

    expect(first.ok).toBe(true);
    expect(first.mode).toBe("vision");
    expect(first.source).toBe("gemini_vision_thumbnail");
    expect(first.vision?.movie_title).toBe("Kalki 2898 AD");
    expect(first.vision?.confidence).toBe(0.93);
    expect(createSpy).toHaveBeenCalledTimes(1);

    // Ensure Gemini Interactions API was called with store: false and structured JSON schema
    const callArg = createSpy.mock.calls[0]?.[0];
    expect(callArg?.store).toBe(false);
    expect(callArg?.model).toBe("gemini-helium");

    // Ensure raw image URL or base64 is NEVER returned or cached
    expect(JSON.stringify(first)).not.toContain("scontent.cdninstagram.com");
    expect(JSON.stringify(first)).not.toContain(VALID_FAKE_PNG_BASE64);

    // Second call hits shortcode cache without re-fetching or re-calling Gemini
    const second = await resolveSharedLinkServer({
      url: "https://www.instagram.com/reel/KalkiReel99/?igsh=tracking123",
      fetchImpl: mockFetch,
      aiClient: mockAi,
    });
    expect(second.cached).toBe(true);
    expect(second.vision?.movie_title).toBe("Kalki 2898 AD");
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("gracefully degrades to pending (not error) when GEMINI_API_KEY is missing on og:image-only Instagram Reel", async () => {
    delete process.env.GEMINI_API_KEY;
    const igHtml = `
      <html><head>
        <title>Instagram</title>
        <meta property="og:url" content="https://www.instagram.com/reel/NoKeyReel88/" />
        <meta property="og:image" content="https://scontent.cdninstagram.com/v/thumb.jpg" />
      </head></html>
    `;
    const mockFetch = vi.fn(async () => {
      return new Response(igHtml, { status: 200, headers: { "content-type": "text/html" } });
    }) as unknown as typeof fetch;

    const res = await resolveSharedLinkServer({
      url: "https://www.instagram.com/reel/NoKeyReel88/",
      fetchImpl: mockFetch,
    });

    expect(res.ok).toBe(true);
    expect(res.mode).toBe("pending");
    expect(res.tier).toBe("pending");
    expect(res.missingGeminiKey).toBe(true);
    expect(res.source).toBe("og_image_no_key");
    expect(res.reason).toContain("GEMINI_API_KEY");
  });

  it("gracefully degrades screenshot analysis when GEMINI_API_KEY is missing and succeeds with mocked Gemini Vision", async () => {
    delete process.env.GEMINI_API_KEY;
    const missingRes = await resolveScreenshotServer({
      imageBase64: VALID_FAKE_PNG_BASE64,
      mimeType: "image/png",
      url: "https://www.instagram.com/reel/NoKeyReel88/",
    });
    expect(missingRes.ok).toBe(true);
    expect(missingRes.tier).toBe("pending");
    expect(missingRes.missingGeminiKey).toBe(true);
    expect(missingRes.source).toBe("screenshot_no_key");

    const mockAi: GeminiInteractionsClientLike = {
      interactions: {
        create: vi.fn(async () => ({
          output_text: JSON.stringify({
            movie_title: "Manjummel Boys",
            year: "2024",
            language: "Malayalam",
            actors: ["Soubin Shahir"],
            confidence: 0.89,
            evidence: "Title card 'MANJUMMEL BOYS' visible in screenshot",
          }),
        })),
      },
    };
    const visionRes = await resolveScreenshotServer({
      imageBase64: VALID_FAKE_PNG_BASE64,
      mimeType: "image/png",
      url: "https://www.instagram.com/reel/NoKeyReel88/",
      aiClient: mockAi,
    });
    expect(visionRes.ok).toBe(true);
    expect(visionRes.mode).toBe("vision");
    expect(visionRes.source).toBe("gemini_vision_screenshot");
    expect(visionRes.vision?.movie_title).toBe("Manjummel Boys");

    // Validation rejects non-image MIME types cleanly
    const badMime = validateBase64Image(VALID_FAKE_PNG_BASE64, "application/pdf");
    expect(badMime.ok).toBe(false);
  });

  it("supports all 7 platforms, Reel short-form aliases, JSON-LD VideoObject, TikTok hydration, oEmbed thumbnailUrl & 2-pass link-preview UA", async () => {
    // 1. All 7 platforms + short-form hosts & canonical cache keys
    expect(isAllowedShareTargetUrl("https://instagr.am/reel/AbCd12345/")).toBe(true);
    expect(isAllowedShareTargetUrl("https://www.instagram.com/share/reel/AbCd12345/")).toBe(true);
    expect(isAllowedShareTargetUrl("https://fb.watch/xyz98765/")).toBe(true);
    expect(isAllowedShareTargetUrl("https://www.facebook.com/share/r/fbReel12345/")).toBe(true);
    expect(isAllowedShareTargetUrl("https://music.youtube.com/watch?v=abcDEF12345")).toBe(true);
    expect(isAllowedShareTargetUrl("https://www.youtube-nocookie.com/embed/abcDEF12345")).toBe(true);
    expect(isAllowedShareTargetUrl("https://redd.it/1a2b3c4")).toBe(true);
    expect(isAllowedShareTargetUrl("https://old.reddit.com/r/tollywood/comments/1a2b3c4/hi_nanna/")).toBe(true);
    expect(isAllowedThumbnailUrl("https://i.redd.it/poster123.jpg")).toBe(true);
    expect(isAllowedThumbnailUrl("https://p16-sign-sg.tiktokcdn-eu.com/cover.jpeg")).toBe(true);

    expect(extractShareShortcode("https://instagr.am/reel/AbCd12345/")).toBe("ig:AbCd12345");
    expect(extractShareShortcode("https://www.facebook.com/share/r/fbReel12345/")).toBe("fb:fbReel12345");
    expect(extractShareShortcode("https://vm.tiktok.com/ZM9abc123/")).toBe("tt:ZM9abc123");
    expect(extractShareShortcode("https://redd.it/1a2b3c4")).toBe("rd:1a2b3c4");
    expect(extractShareShortcode("https://www.reddit.com/r/tollywood/comments/1a2b3c4/hi_nanna/")).toBe("rd:1a2b3c4");

    // 2. Weak short-form hashtag-only filler detection
    expect(hasStrongTextSignal("#reels #viral #fyp @cinema")).toBe(false);
    expect(hasStrongTextSignal("Kalki 2898 AD Prabhas trailer")).toBe(true);

    // 3. JSON-LD VideoObject + htmlparser2 streaming SAX extraction
    const ldHtml = `
      <html><head>
        <title>TikTok - Make Your Day</title>
        <script type="application/ld+json">
          {"@context":"https://schema.org","@type":"VideoObject","name":"Manjummel Boys (2024) survival scene","description":"Must watch Malayalam thriller dubbed in Telugu","thumbnailUrl":"https://p16-sign-sg.tiktokcdn.com/obj/cover.jpg"}
        </script>
      </head><body></body></html>
    `;
    const ldMeta = await extractStructuredMetadataFromHtml(ldHtml);
    expect(ldMeta.title).toBe("Manjummel Boys (2024) survival scene");
    expect(ldMeta.description).toContain("Malayalam thriller");
    expect(ldMeta.image).toBe("https://p16-sign-sg.tiktokcdn.com/obj/cover.jpg");

    // 3b. Malformed/multi-line/HTML-entity meta tags + oEmbed discovery via htmlparser2
    const messyHtml = `
      <html><head>
        <meta
          property="og:title"
          content="Devara: Part 1 &amp; &#39;Fear Song&#39; Promo"
        >
        <meta name="twitter:description" content="Jr NTR &quot;action&quot; teaser
        releasing worldwide">
        <meta property="og:image:secure_url" content="https://i.ytimg.com/vi/abcDEF12345/hqdefault.jpg">
        <link rel="alternate" type="application/json+oembed" href="https://www.youtube.com/oembed?url=https%3A%2F%2Fyoutu.be%2FabcDEF12345&amp;format=json">
      </head><body><div><span>unclosed</div></body></html>
    `;
    const messyMeta = await extractStructuredMetadataFromHtml(messyHtml);
    expect(messyMeta.title).toBe("Devara: Part 1 & 'Fear Song' Promo");
    expect(messyMeta.description).toContain('Jr NTR "action" teaser');
    expect(messyMeta.image).toBe("https://i.ytimg.com/vi/abcDEF12345/hqdefault.jpg");
    expect(messyMeta.oembedDiscoveryUrl).toBe(
      "https://www.youtube.com/oembed?url=https%3A%2F%2Fyoutu.be%2FabcDEF12345&format=json"
    );

    // 4. TikTok __UNIVERSAL_DATA_FOR_REHYDRATION__ hydration JSON extraction
    const hydrationHtml = `
      <html><head><title>TikTok</title></head><body>
        <script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">
          {"__DEFAULT_SCOPE__":{"webapp.video-detail":{"itemInfo":{"itemStruct":{"desc":"Hi Nanna Nani emotional climax edit","video":{"cover":"https://p16-sign-sg.tiktokcdn.com/hi-nanna.jpg"}}}}}}
        </script>
      </body></html>
    `;
    const ttMeta = parseOpenGraphTags(hydrationHtml);
    expect(ttMeta.description).toBe("Hi Nanna Nani emotional climax edit");
    expect(ttMeta.image).toBe("https://p16-sign-sg.tiktokcdn.com/hi-nanna.jpg");

    // 5. TikTok & Reddit oEmbed preserve allowlisted thumbnailUrl
    const oembedFetch = vi.fn(async (url: string | URL | Request) => {
      const s = String(url);
      if (s.includes("tiktok.com/oembed")) {
        return new Response(
          JSON.stringify({
            title: "#reels #viral #fyp",
            author_name: "cineclip",
            thumbnail_url: "https://p16-sign-sg.tiktokcdn.com/tt-thumb.jpg",
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (s.includes("reddit.com/oembed")) {
        return new Response(
          JSON.stringify({
            title: "Just watched Kalki 2898 AD in IMAX",
            author_name: "u/telugucine",
            thumbnail_url: "https://i.redd.it/kalki_poster.jpg",
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response("<html><head><title>TikTok - Make Your Day</title></head></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }) as unknown as typeof fetch;

    const rdOembed = await fetchPlatformOEmbed(
      "https://www.reddit.com/r/tollywood/comments/1a2b3c4/kalki/",
      "reddit",
      oembedFetch
    );
    expect(rdOembed?.thumbnailUrl).toBe("https://i.redd.it/kalki_poster.jpg");

    // 6. Hashtag-only TikTok oEmbed triggers Gemini Vision via oEmbed thumbnailUrl AND strips thumbnailUrl from output
    const fakePng = Buffer.from(VALID_FAKE_PNG_BASE64, "base64");
    const visionFetch = vi.fn(async (url: string | URL | Request) => {
      const s = String(url);
      if (s.includes("tiktok.com/oembed")) {
        return new Response(
          JSON.stringify({
            title: "#reels #viral #fyp",
            author_name: "cineclip",
            thumbnail_url: "https://p16-sign-sg.tiktokcdn.com/tt-thumb.jpg",
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      if (s.includes("tiktokcdn.com")) {
        return new Response(fakePng, { status: 200, headers: { "content-type": "image/png" } });
      }
      return new Response("<html><head><title>TikTok</title></head></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }) as unknown as typeof fetch;

    const visionAi: GeminiInteractionsClientLike = {
      interactions: {
        create: vi.fn(async () => ({
          output_text: JSON.stringify({
            movie_title: "RRR",
            year: "2022",
            language: "Telugu",
            actors: ["Ram Charan"],
            confidence: 0.91,
            evidence: "RRR poster frame visible in video thumbnail",
          }),
        })),
      },
    };

    const ttRes = await resolveSharedLinkServer({
      url: "https://www.tiktok.com/@cineclip/video/745678901234567890",
      fetchImpl: visionFetch,
      aiClient: visionAi,
      bypassCache: true,
    });
    expect(ttRes.mode).toBe("vision");
    expect(ttRes.vision?.movie_title).toBe("RRR");
    expect(JSON.stringify(ttRes)).not.toContain("tt-thumb.jpg");

    // 7. 2-pass link-preview UA retry recovers OG tags when Pass 1 returns empty shell
    let htmlCalls = 0;
    const uaRetryFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      htmlCalls += 1;
      const ua = (init?.headers as Record<string, string> | undefined)?.["User-Agent"] || "";
      if (ua.includes("WhatsApp")) {
        return new Response(
          `<html><head><meta property="og:title" content="Kalki 2898 AD Reel" /></head></html>`,
          { status: 200, headers: { "content-type": "text/html" } }
        );
      }
      return new Response("<html><head><title>Instagram</title></head></html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    }) as unknown as typeof fetch;

    const retryRes = await resolveSharedLinkServer({
      url: "https://www.instagram.com/reel/RetryUaReel77/",
      fetchImpl: uaRetryFetch,
      bypassCache: true,
    });
    // Pass 1 (Chrome) + parallel fallback passes (WhatsApp & omitUserAgent)
    expect(htmlCalls).toBe(3);
    expect(retryRes.mode).toBe("text_signals");
    expect(retryRes.extractedText).toContain("Kalki 2898 AD");
  });
});
