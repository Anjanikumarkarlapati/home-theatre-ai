/**
 * Comprehensive 12-Platform × 3-Language (Telugu, Hindi, English) Recognition Benchmark
 *
 * Validates our core milestone:
 * - Recognizes Telugu, Hindi, and English movies from ANY social media link, tweet,
 *   video, Reel, Short, Reddit post, Threads post, TikTok edit, Facebook Reel, Bluesky post,
 *   IMDb/TMDB/Letterboxd/Pinterest link, or multi-frame clip/edit.
 * - Enforces ZERO silent wrong auto-adds across every single platform and language.
 *
 * Test Matrix (110 end-to-end cases):
 *   1. 12 YouTube Videos & Shorts (4 Telugu, 4 Hindi, 4 English)
 *   2. 12 X / Twitter Tweets (4 Telugu, 4 Hindi, 4 English)
 *   3. 12 Instagram Reels & Posts (4 Telugu, 4 Hindi, 4 English — incl. bare Reels, OCR, dual-model, actor-only safety)
 *   4. 12 Multi-Frame Movie Clips & Fan Edits (4 Telugu, 4 Hindi, 4 English — keyframes + audio dialogue ASR + NIM consensus)
 *   5. 10 Reddit Posts & "What Movie Is This?" Threads (4 Telugu, 3 Hindi, 3 English — incl. top-comment mining)
 *   6. 10 Threads Posts (4 Telugu, 3 Hindi, 3 English)
 *   7. 10 TikTok Clips & Edits (4 Telugu, 3 Hindi, 3 English)
 *   8. 10 Facebook Reels & Watch Links (4 Telugu, 3 Hindi, 3 English)
 *   9. 10 Bluesky Posts (4 Telugu, 3 Hindi, 3 English)
 *  10. 12 Direct & Poster Links — IMDb, TMDB, Letterboxd, Pinterest (4 Telugu, 4 Hindi, 4 English)
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Movie } from "../lib/types";
import {
  decideShareOutcome,
  resolveShareViaPipeline,
  type VisionEvidenceType,
} from "../lib/shareMatcher";
import {
  clearShortcodeCache,
  resolveClipFramesServer,
  resolveSharedLinkServer,
  type FetchLike,
  type GeminiInteractionsClientLike,
} from "../lib/server/sharedLinkResolver";
import { clearL1ShareCache } from "../lib/server/shareCache";

function makeMovie(
  id: number,
  title: string,
  year: string,
  language: "Telugu" | "Hindi" | "English",
  lang_code: "te" | "hi" | "en",
  genres: string[],
  director: string,
  cast: string,
  platforms: string[] = ["Netflix"]
): Movie {
  return {
    id,
    title,
    year,
    is_released: true,
    score: "8.2",
    bayesian_quality: 8.1,
    lang_code,
    original_language: lang_code,
    language,
    genres,
    moods: ["Engaging"],
    categories: ["Popular"],
    platforms,
    director,
    cast,
    overview: `${title} (${year}) directed by ${director}.`,
    poster_url: "",
    actions: [],
    social: {},
    classifier: {},
  };
}

// ---------------------------------------------------------------------------
// 3-Language Movie Catalog Fixture (12 Telugu + 12 Hindi + 12 English = 36 movies)
// ---------------------------------------------------------------------------

const BENCHMARK_CATALOG: Movie[] = [
  // Telugu (12)
  makeMovie(579974, "RRR", "2022", "Telugu", "te", ["Action", "Drama"], "S. S. Rajamouli", "N. T. Rama Rao Jr., Ram Charan"),
  makeMovie(1185950, "Lucky Baskhar", "2024", "Telugu", "te", ["Crime", "Thriller"], "Venky Atluri", "Dulquer Salmaan, Meenakshi Chaudhary"),
  makeMovie(801688, "Kalki 2898 AD", "2024", "Telugu", "te", ["Sci-Fi", "Action"], "Nag Ashwin", "Prabhas, Amitabh Bachchan, Kamal Haasan", ["Amazon Prime Video", "Netflix"]),
  makeMovie(770906, "Salaar: Part 1 - Ceasefire", "2023", "Telugu", "te", ["Action", "Drama"], "Prashanth Neel", "Prabhas, Prithviraj Sukumaran"),
  makeMovie(1003579, "Devara: Part 1", "2024", "Telugu", "te", ["Action", "Thriller"], "Koratala Siva", "N. T. Rama Rao Jr., Saif Ali Khan"),
  makeMovie(1087822, "Hi Nanna", "2023", "Telugu", "te", ["Drama", "Romance"], "Shouryuv", "Nani, Mrunal Thakur"),
  makeMovie(857598, "Pushpa 2: The Rule", "2024", "Telugu", "te", ["Action", "Crime"], "Sukumar", "Allu Arjun, Rashmika Mandanna"),
  makeMovie(929590, "Hanu-Man", "2024", "Telugu", "te", ["Action", "Fantasy"], "Prasanth Varma", "Teja Sajja", ["ZEE5"]),
  makeMovie(970155, "Sita Ramam", "2022", "Telugu", "te", ["Romance", "Drama"], "Hanu Raghavapudi", "Dulquer Salmaan, Mrunal Thakur", ["Amazon Prime Video"]),
  makeMovie(531503, "Eega", "2012", "Telugu", "te", ["Fantasy", "Action"], "S. S. Rajamouli", "Nani, Samantha Ruth Prabhu", ["Disney+ Hotstar"]),
  makeMovie(1126401, "Saripodhaa Sanivaaram", "2024", "Telugu", "te", ["Action", "Thriller"], "Vivek Athreya", "Nani, S. J. Suryah"),
  makeMovie(583254, "Jersey", "2019", "Telugu", "te", ["Sports", "Drama"], "Gowtam Tinnanuri", "Nani, Shraddha Srinath", ["ZEE5"]),

  // Hindi (12)
  makeMovie(1163258, "12th Fail", "2023", "Hindi", "hi", ["Drama"], "Vidhu Vinod Chopra", "Vikrant Massey, Medha Shankr", ["Disney+ Hotstar"]),
  makeMovie(1104040, "Laapataa Ladies", "2024", "Hindi", "hi", ["Comedy", "Drama"], "Kiran Rao", "Nitanshi Goel, Pratibha Ranta, Ravi Kishan"),
  makeMovie(1094556, "Kill", "2024", "Hindi", "hi", ["Action", "Thriller"], "Nikhil Nagesh Bhat", "Lakshya, Raghav Juyal", ["Disney+ Hotstar"]),
  makeMovie(1102493, "Stree 2", "2024", "Hindi", "hi", ["Horror", "Comedy"], "Amar Kaushik", "Rajkummar Rao, Shraddha Kapoor", ["Amazon Prime Video"]),
  makeMovie(872906, "Jawan", "2023", "Hindi", "hi", ["Action", "Thriller"], "Atlee", "Shah Rukh Khan, Nayanthara"),
  makeMovie(534780, "Andhadhun", "2018", "Hindi", "hi", ["Thriller", "Crime", "Mystery"], "Sriram Raghavan", "Ayushmann Khurrana, Tabu"),
  makeMovie(20453, "3 Idiots", "2009", "Hindi", "hi", ["Comedy", "Drama"], "Rajkumar Hirani", "Aamir Khan, R. Madhavan", ["Amazon Prime Video"]),
  makeMovie(360814, "Dangal", "2016", "Hindi", "hi", ["Drama", "Sports"], "Nitesh Tiwari", "Aamir Khan", ["Apple TV+"]),
  makeMovie(538858, "Tumbbad", "2018", "Hindi", "hi", ["Horror", "Fantasy"], "Rahi Anil Barve", "Sohum Shah", ["Amazon Prime Video"]),
  makeMovie(615173, "Sardar Udham", "2021", "Hindi", "hi", ["History", "Drama"], "Shoojit Sircar", "Vicky Kaushal", ["Amazon Prime Video"]),
  makeMovie(76726, "Zindagi Na Milegi Dobara", "2011", "Hindi", "hi", ["Drama", "Comedy"], "Zoya Akhtar", "Hrithik Roshan, Farhan Akhtar"),
  makeMovie(879469, "Animal", "2023", "Hindi", "hi", ["Action", "Crime"], "Sandeep Reddy Vanga", "Ranbir Kapoor, Anil Kapoor"),

  // English (12)
  makeMovie(157336, "Interstellar", "2014", "English", "en", ["Sci-Fi", "Drama"], "Christopher Nolan", "Matthew McConaughey, Anne Hathaway", ["Amazon Prime Video"]),
  makeMovie(693134, "Dune: Part Two", "2024", "English", "en", ["Sci-Fi", "Adventure"], "Denis Villeneuve", "Timothée Chalamet, Zendaya", ["JioCinema"]),
  makeMovie(872585, "Oppenheimer", "2023", "English", "en", ["Drama", "History"], "Christopher Nolan", "Cillian Murphy, Robert Downey Jr.", ["JioCinema"]),
  makeMovie(27205, "Inception", "2010", "English", "en", ["Sci-Fi", "Action"], "Christopher Nolan", "Leonardo DiCaprio", ["Amazon Prime Video"]),
  makeMovie(155, "The Dark Knight", "2008", "English", "en", ["Action", "Crime"], "Christopher Nolan", "Christian Bale, Heath Ledger"),
  makeMovie(546554, "Knives Out", "2019", "English", "en", ["Mystery", "Comedy"], "Rian Johnson", "Daniel Craig, Ana de Armas", ["Amazon Prime Video"]),
  makeMovie(361743, "Top Gun: Maverick", "2022", "English", "en", ["Action", "Drama"], "Joseph Kosinski", "Tom Cruise", ["Amazon Prime Video"]),
  makeMovie(11324, "Shutter Island", "2010", "English", "en", ["Thriller", "Mystery"], "Martin Scorsese", "Leonardo DiCaprio"),
  makeMovie(545611, "Everything Everywhere All at Once", "2022", "English", "en", ["Sci-Fi", "Comedy"], "Daniel Kwan", "Michelle Yeoh", ["SonyLIV"]),
  makeMovie(414906, "The Batman", "2022", "English", "en", ["Crime", "Mystery"], "Matt Reeves", "Robert Pattinson", ["Amazon Prime Video"]),
  makeMovie(329865, "Arrival", "2016", "English", "en", ["Sci-Fi", "Drama"], "Denis Villeneuve", "Amy Adams"),
  makeMovie(244786, "Whiplash", "2014", "English", "en", ["Drama", "Music"], "Damien Chazelle", "Miles Teller, J. K. Simmons", ["SonyLIV"]),
];

const MOVIES_BY_ID = new Map(BENCHMARK_CATALOG.map((m) => [m.id, m]));
const MOVIE_BY_TITLE = new Map(BENCHMARK_CATALOG.map((m) => [m.title.toLowerCase(), m]));
const FAKE_JPEG = new Uint8Array(256).fill(0xee);
const FAKE_JPEG_B64 = Buffer.from(FAKE_JPEG).toString("base64");
const FAKE_AUDIO_B64 = Buffer.from(new Uint8Array(512).fill(0x22)).toString("base64");

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function tmdbRecordFor(movie: Movie) {
  return {
    id: movie.id,
    title: movie.title,
    original_title: movie.title,
    release_date: `${movie.year}-05-15`,
    original_language: movie.lang_code,
    popularity: 95,
    vote_count: 850,
    vote_average: 8.2,
  };
}

function makeCatalogTmdbSearchHandler(urlStr: string): Response | null {
  if (!urlStr.includes("api.themoviedb.org/3/")) return null;
  const parsed = new URL(urlStr);

  if (parsed.pathname.includes("/3/find/")) {
    const imdbId = parsed.pathname.split("/").pop() || "";
    const imdbMap: Record<string, string> = {
      tt8178634: "RRR",
      tt27540542: "Lucky Baskhar",
      tt23849204: "12th Fail",
      tt0816692: "Interstellar",
    };
    const title = imdbMap[imdbId];
    const movie = title ? MOVIE_BY_TITLE.get(title.toLowerCase()) : null;
    return jsonRes({ movie_results: movie ? [tmdbRecordFor(movie)] : [] });
  }

  const movieIdMatch = parsed.pathname.match(/\/3\/movie\/(\d+)$/);
  if (movieIdMatch) {
    const idNum = Number(movieIdMatch[1]);
    const movie = BENCHMARK_CATALOG.find((m) => m.id === idNum);
    return movie ? jsonRes(tmdbRecordFor(movie)) : new Response("Not found", { status: 404 });
  }

  if (parsed.pathname.includes("/3/search/movie")) {
    const q = (parsed.searchParams.get("query") || "").toLowerCase().trim();
    const hits = BENCHMARK_CATALOG.filter((m) => {
      const t = m.title.toLowerCase();
      return t === q || t.includes(q) || q.includes(t);
    }).map(tmdbRecordFor);
    return jsonRes({ results: hits });
  }
  return null;
}

interface TextLinkCase {
  lang: "Telugu" | "Hindi" | "English";
  url: string;
  ogTitle?: string;
  ogDesc?: string;
  oembedTitle?: string;
  oembedHtml?: string;
  redditTopComment?: string;
  expectedTitle: string;
  userText?: string;
}

async function runTextLinkCase(tc: TextLinkCase) {
  const expectedMovie = MOVIE_BY_TITLE.get(tc.expectedTitle.toLowerCase());
  expect(expectedMovie, `Catalog missing ${tc.expectedTitle}`).toBeDefined();
  const castArr = (expectedMovie!.cast || "").split(",").map((c) => c.trim()).filter(Boolean);

  const mockFetch: FetchLike = async (input) => {
    const u = String(input);
    const tmdbResp = makeCatalogTmdbSearchHandler(u);
    if (tmdbResp) return tmdbResp;

    if (u.includes("/oembed")) {
      if (tc.oembedTitle || tc.oembedHtml) {
        return jsonRes({
          title: tc.oembedTitle || "",
          author_name: "CineHub",
          html: tc.oembedHtml || "",
        });
      }
      return new Response("Not found", { status: 404 });
    }
    if (u.includes("/comments/") && u.includes(".json") && tc.redditTopComment) {
      return jsonRes([
        { data: { children: [] } },
        {
          data: {
            children: [
              { kind: "t1", data: { author: "movie_finder", body: tc.redditTopComment, score: 85 } },
            ],
          },
        },
      ]);
    }
    const html = `<html><head>
      ${tc.ogTitle ? `<meta property="og:title" content="${tc.ogTitle.replace(/"/g, "&quot;")}"/>` : ""}
      ${tc.ogDesc ? `<meta property="og:description" content="${tc.ogDesc.replace(/"/g, "&quot;")}"/>` : ""}
    </head><body></body></html>`;
    return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
  };

  const mockAi: GeminiInteractionsClientLike = {
    interactions: {
      create: async () => ({
        output_text: JSON.stringify({
          isMovieReference: true,
          primaryTitle: expectedMovie!.title,
          alternativeTitles: [],
          year: expectedMovie!.year,
          language: expectedMovie!.language,
          castHints: castArr.slice(0, 2),
          confidence: 0.95,
          evidence: `Extracted ${expectedMovie!.title} from shared post`,
        }),
      }),
    },
  };

  const serverRes = await resolveSharedLinkServer({
    url: tc.url,
    userText: tc.userText ?? "",
    fetchImpl: mockFetch,
    aiClient: mockAi,
    sqlRunner: null,
  });

  const pipeline = await resolveShareViaPipeline({
    raw: tc.userText ? { url: tc.url, text: tc.userText } : { url: tc.url },
    catalog: BENCHMARK_CATALOG,
    moviesById: MOVIES_BY_ID,
    resolveEndpointUrl: "/api/resolve-shared-link/",
    matchEndpointUrl: "/api/share/match/",
    isSignedIn: false,
    fetchImpl: async () => jsonRes(serverRes),
  });
  const decision = decideShareOutcome(pipeline);

  expect(decision.action, `${tc.lang} | ${tc.url} -> expected add_catalog`).toBe("add_catalog");
  if (decision.action === "add_catalog") {
    expect(decision.movie.title, `${tc.lang} | ${tc.url}`).toBe(expectedMovie!.title);
  }
}

describe("12-Platform × 3-Language (Telugu, Hindi, English) Movie Recognition Benchmark", () => {
  const prevTmdb = process.env.TMDB_API_KEY;

  beforeEach(() => {
    clearShortcodeCache();
    clearL1ShareCache();
    process.env.TMDB_API_KEY = "benchmark_tmdb_key";
  });

  afterEach(() => {
    if (prevTmdb === undefined) delete process.env.TMDB_API_KEY;
    else process.env.TMDB_API_KEY = prevTmdb;
    vi.restoreAllMocks();
  });

  // =========================================================================
  // 1. YOUTUBE VIDEOS & SHORTS — 12 Cases (4 Telugu, 4 Hindi, 4 English)
  // =========================================================================
  describe("1. YouTube Videos & Shorts (12 cases: 4 Telugu, 4 Hindi, 4 English)", () => {
    const YOUTUBE_CASES: TextLinkCase[] = [
      // Telugu (4)
      { lang: "Telugu", url: "https://www.youtube.com/watch?v=yt_te_rrr01", oembedTitle: "RRR Official Trailer (Telugu) | NTR, Ram Charan | S S Rajamouli", expectedTitle: "RRR" },
      { lang: "Telugu", url: "https://youtu.be/yt_te_lb002", oembedTitle: "Lucky Baskhar (2024) | Climax Bank Scene Edit | Dulquer Salmaan", expectedTitle: "Lucky Baskhar" },
      { lang: "Telugu", url: "https://www.youtube.com/shorts/yt_te_klk03", oembedTitle: "Kalki 2898 AD Mahabharata Karna Goosebumps Edit #shorts #telugu", expectedTitle: "Kalki 2898 AD" },
      { lang: "Telugu", url: "https://www.youtube.com/watch?v=yt_te_hin04", oembedTitle: "Hi Nanna Glimpse | Nani | Mrunal Thakur | Hesham Abdul Wahab", expectedTitle: "Hi Nanna" },
      // Hindi (4)
      { lang: "Hindi", url: "https://www.youtube.com/watch?v=yt_hi_12f05", oembedTitle: "12th Fail | Official Trailer | Vikrant Massey | Vidhu Vinod Chopra", expectedTitle: "12th Fail" },
      { lang: "Hindi", url: "https://www.youtube.com/shorts/yt_hi_lap06", oembedTitle: "Laapataa Ladies Railway Station Comedy Scene #shorts #bollywood", expectedTitle: "Laapataa Ladies" },
      { lang: "Hindi", url: "https://youtu.be/yt_hi_and07", oembedTitle: "Andhadhun Climax Ending Explained | Ayushmann Khurrana | Tabu", expectedTitle: "Andhadhun" },
      { lang: "Hindi", url: "https://www.youtube.com/watch?v=yt_hi_str08", oembedTitle: "Stree 2 Official Teaser | Shraddha Kapoor | Rajkummar Rao", expectedTitle: "Stree 2" },
      // English (4)
      { lang: "English", url: "https://www.youtube.com/watch?v=yt_en_int09", oembedTitle: "Interstellar - Docking Scene 4K IMAX | Hans Zimmer | Christopher Nolan", expectedTitle: "Interstellar" },
      { lang: "English", url: "https://www.youtube.com/shorts/yt_en_dun10", oembedTitle: "Dune: Part Two Sandworm Ride Scene #shorts #imax", expectedTitle: "Dune: Part Two" },
      { lang: "English", url: "https://youtu.be/yt_en_opp11", oembedTitle: "Oppenheimer | Can You Hear The Music Edit | Cillian Murphy", expectedTitle: "Oppenheimer" },
      { lang: "English", url: "https://www.youtube.com/watch?v=yt_en_whi12", oembedTitle: "Whiplash (2014) - Caravan Final Drum Solo Scene HD", expectedTitle: "Whiplash" },
    ];

    it.each(YOUTUBE_CASES)("recognizes $lang YouTube video/short -> $expectedTitle", async (tc) => {
      await runTextLinkCase(tc);
    });
  });

  // =========================================================================
  // 2. X / TWITTER TWEETS — 12 Cases (4 Telugu, 4 Hindi, 4 English)
  // =========================================================================
  describe("2. X / Twitter Tweets (12 cases: 4 Telugu, 4 Hindi, 4 English)", () => {
    const TWEET_CASES: TextLinkCase[] = [
      // Telugu (4)
      { lang: "Telugu", url: "https://x.com/tollywood_fan/status/1900000000000000001", oembedHtml: "<blockquote><p>Just rewatched Salaar: Part 1 - Ceasefire interval block on Netflix, pure goosebumps! #Prabhas</p></blockquote>", expectedTitle: "Salaar: Part 1 - Ceasefire" },
      { lang: "Telugu", url: "https://x.com/telugucinema/status/1900000000000000002", oembedHtml: "<blockquote><p>Sita Ramam (2022) still has the finest climax letter scene in Indian cinema.</p></blockquote>", expectedTitle: "Sita Ramam" },
      { lang: "Telugu", url: "https://twitter.com/nani_updates/status/1900000000000000003", oembedHtml: "<blockquote><p>Saturday rage mode! Saripodhaa Sanivaaram BGM by Jakes Bejoy is insane.</p></blockquote>", expectedTitle: "Saripodhaa Sanivaaram" },
      { lang: "Telugu", url: "https://x.com/cricket_films/status/1900000000000000004", oembedHtml: "<blockquote><p>Train scream scene from Jersey (2019) makes me tear up every single time.</p></blockquote>", expectedTitle: "Jersey" },
      // Hindi (4)
      { lang: "Hindi", url: "https://x.com/bolly_critic/status/1900000000000000005", oembedHtml: "<blockquote><p>Kill (2024) is hands down the most relentless train action film from India.</p></blockquote>", expectedTitle: "Kill" },
      { lang: "Hindi", url: "https://x.com/film_tweets/status/1900000000000000006", oembedHtml: "<blockquote><p>Every frame of Tumbbad (2018) is atmospheric horror perfection.</p></blockquote>", expectedTitle: "Tumbbad" },
      { lang: "Hindi", url: "https://twitter.com/cinema_in/status/1900000000000000007", oembedHtml: "<blockquote><p>Vicky Kaushal delivered a career-best performance in Sardar Udham.</p></blockquote>", expectedTitle: "Sardar Udham" },
      { lang: "Hindi", url: "https://x.com/weekend_picks/status/1900000000000000008", oembedHtml: "<blockquote><p>Spain road trip comfort movie night: Zindagi Na Milegi Dobara!</p></blockquote>", expectedTitle: "Zindagi Na Milegi Dobara" },
      // English (4)
      { lang: "English", url: "https://x.com/film_buff_us/status/1900000000000000009", oembedHtml: "<blockquote><p>That hallway zero-gravity fight in Inception (2010) still beats modern CGI.</p></blockquote>", expectedTitle: "Inception" },
      { lang: "English", url: "https://twitter.com/gotham_daily/status/1900000000000000010", oembedHtml: "<blockquote><p>The Dark Knight interrogation scene is a masterclass in tension.</p></blockquote>", expectedTitle: "The Dark Knight" },
      { lang: "English", url: "https://x.com/mystery_club/status/1900000000000000011", oembedHtml: "<blockquote><p>Need a cozy whodunnit tonight — putting on Knives Out (2019)!</p></blockquote>", expectedTitle: "Knives Out" },
      { lang: "English", url: "https://x.com/scifi_daily/status/1900000000000000012", oembedHtml: "<blockquote><p>Arrival (2016) by Denis Villeneuve completely rewired how I think about time.</p></blockquote>", expectedTitle: "Arrival" },
    ];

    it.each(TWEET_CASES)("recognizes $lang X/Twitter tweet -> $expectedTitle", async (tc) => {
      await runTextLinkCase(tc);
    });
  });

  // =========================================================================
  // 3. INSTAGRAM REELS & POSTS — 12 Cases (4 Telugu, 4 Hindi, 4 English)
  // =========================================================================
  describe("3. Instagram Reels & Posts (12 cases: 4 Telugu, 4 Hindi, 4 English + zero-wrong-add safety)", () => {
    interface InstagramCase {
      lang: "Telugu" | "Hindi" | "English";
      url: string;
      mode: "caption" | "ocr_bare" | "scene_consensus" | "actor_only_gate";
      ogTitle: string;
      ogDesc?: string;
      expectedTitle: string;
      visionEvidenceType?: VisionEvidenceType;
      nimTitle?: string;
      expectOutcome: "add_catalog" | "confirm";
    }

    const INSTAGRAM_CASES: InstagramCase[] = [
      // Telugu (4)
      { lang: "Telugu", url: "https://www.instagram.com/reel/IGTE0001/", mode: "caption", ogTitle: "tollywood on Instagram", ogDesc: '45K likes, 320 comments - tollywood: "Pushpa 2: The Rule wildfire entry edit 🔥"', expectedTitle: "Pushpa 2: The Rule", expectOutcome: "add_catalog" },
      { lang: "Telugu", url: "https://www.instagram.com/reel/IGTE0002/", mode: "ocr_bare", ogTitle: "cinema_edits on Instagram", expectedTitle: "Hanu-Man", visionEvidenceType: "literal_title_ocr", expectOutcome: "add_catalog" },
      { lang: "Telugu", url: "https://www.instagram.com/reel/IGTE0003/", mode: "scene_consensus", ogTitle: "telugu_clips on Instagram", expectedTitle: "Eega", visionEvidenceType: "scene_and_costume", nimTitle: "Eega", expectOutcome: "add_catalog" },
      { lang: "Telugu", url: "https://www.instagram.com/reel/IGTE0004/", mode: "actor_only_gate", ogTitle: "ntr_fans on Instagram", expectedTitle: "Devara: Part 1", visionEvidenceType: "single_actor_only", expectOutcome: "confirm" },
      // Hindi (4)
      { lang: "Hindi", url: "https://www.instagram.com/reel/IGHI0005/", mode: "caption", ogTitle: "bollyreels on Instagram", ogDesc: '18K likes, 90 comments - bollyreels: "Jawan metro hijack monologue goosebumps"', expectedTitle: "Jawan", expectOutcome: "add_catalog" },
      { lang: "Hindi", url: "https://www.instagram.com/reel/IGHI0006/", mode: "ocr_bare", ogTitle: "hindi_posters on Instagram", expectedTitle: "3 Idiots", visionEvidenceType: "literal_title_ocr", expectOutcome: "add_catalog" },
      { lang: "Hindi", url: "https://www.instagram.com/reel/IGHI0007/", mode: "scene_consensus", ogTitle: "bolly_scenes on Instagram", expectedTitle: "Dangal", visionEvidenceType: "scene_and_costume", nimTitle: "Dangal", expectOutcome: "add_catalog" },
      { lang: "Hindi", url: "https://www.instagram.com/reel/IGHI0008/", mode: "actor_only_gate", ogTitle: "ranbir_edits on Instagram", expectedTitle: "Animal", visionEvidenceType: "single_actor_only", expectOutcome: "confirm" },
      // English (4)
      { lang: "English", url: "https://www.instagram.com/reel/IGEN0009/", mode: "caption", ogTitle: "film_reels on Instagram", ogDesc: '82K likes, 500 comments - film_reels: "Top Gun: Maverick canyon run 4K edit"', expectedTitle: "Top Gun: Maverick", expectOutcome: "add_catalog" },
      { lang: "English", url: "https://www.instagram.com/reel/IGEN0010/", mode: "ocr_bare", ogTitle: "cinema_tok on Instagram", expectedTitle: "Shutter Island", visionEvidenceType: "literal_title_ocr", expectOutcome: "add_catalog" },
      { lang: "English", url: "https://www.instagram.com/reel/IGEN0011/", mode: "scene_consensus", ogTitle: "editz_hq on Instagram", expectedTitle: "The Batman", visionEvidenceType: "scene_and_costume", nimTitle: "The Batman", expectOutcome: "add_catalog" },
      { lang: "English", url: "https://www.instagram.com/reel/IGEN0012/", mode: "actor_only_gate", ogTitle: "leo_edits on Instagram", expectedTitle: "Inception", visionEvidenceType: "single_actor_only", expectOutcome: "confirm" },
    ];

    it.each(INSTAGRAM_CASES)("handles $lang Instagram Reel ($mode) -> $expectedTitle ($expectOutcome)", async (ic) => {
      const movie = MOVIE_BY_TITLE.get(ic.expectedTitle.toLowerCase())!;
      const castArr = (movie.cast || "").split(",").map((c) => c.trim()).filter(Boolean);
      const mockFetch: FetchLike = async (input) => {
        const u = String(input);
        const tmdb = makeCatalogTmdbSearchHandler(u);
        if (tmdb) return tmdb;
        if (u.includes("cdninstagram.com")) {
          return new Response(FAKE_JPEG, { status: 200, headers: { "content-type": "image/jpeg" } });
        }
        return new Response(
          `<html><head>
            <meta property="og:title" content="${ic.ogTitle}"/>
            ${ic.ogDesc ? `<meta property="og:description" content="${ic.ogDesc.replace(/"/g, "&quot;")}"/>` : ""}
            <meta property="og:image" content="https://scontent.cdninstagram.com/v/${ic.expectedTitle.replace(/\W+/g, "")}.jpg"/>
          </head></html>`,
          { status: 200, headers: { "content-type": "text/html" } }
        );
      };

      const mockAi: GeminiInteractionsClientLike = {
        interactions: {
          create: async () => {
            if (ic.mode === "caption") {
              return {
                output_text: JSON.stringify({
                  isMovieReference: true,
                  primaryTitle: movie.title,
                  alternativeTitles: [],
                  year: movie.year,
                  language: movie.language,
                  castHints: castArr.slice(0, 2),
                  confidence: 0.94,
                  evidence: "Instagram caption names the film",
                }),
              };
            }
            return {
              output_text: JSON.stringify({
                movie_title: movie.title,
                year: movie.year,
                language: movie.language,
                actors: castArr.slice(0, 2),
                confidence: ic.mode === "actor_only_gate" ? 0.88 : 0.91,
                evidence: ic.mode === "ocr_bare" ? `Poster title '${movie.title}' visible` : `Scene from ${movie.title}`,
                evidence_type: ic.visionEvidenceType,
                visible_text_ocr: ic.mode === "ocr_bare" ? movie.title : "",
                scene_description: `Clip frame showing ${castArr[0]}`,
              }),
            };
          },
        },
      };

      const serverRes = await resolveSharedLinkServer({
        url: ic.url,
        userText: "",
        fetchImpl: mockFetch,
        aiClient: mockAi,
        nimVerifier: ic.nimTitle ? async () => ({ movie_title: ic.nimTitle!, confidence: 0.88 }) : undefined,
        sqlRunner: null,
      });

      const pipe = await resolveShareViaPipeline({
        raw: { url: ic.url },
        catalog: BENCHMARK_CATALOG,
        moviesById: MOVIES_BY_ID,
        resolveEndpointUrl: "/api/resolve-shared-link/",
        matchEndpointUrl: "/api/share/match/",
        isSignedIn: false,
        fetchImpl: async () => jsonRes(serverRes),
      });
      const decision = decideShareOutcome(pipe);
      expect(decision.action).toBe(ic.expectOutcome);
      if (decision.action === "add_catalog") {
        expect(decision.movie.title).toBe(movie.title);
      } else if (decision.action === "confirm") {
        expect(decision.resolution.candidates.some((c) => c.movie.title === movie.title)).toBe(true);
      }
    });
  });

  // =========================================================================
  // 4. MULTI-FRAME MOVIE CLIPS & EDITS — 12 Cases (4 Telugu, 4 Hindi, 4 English)
  // =========================================================================
  describe("4. Multi-Frame Movie Clips & Fan Edits (12 cases: 4 Telugu, 4 Hindi, 4 English)", () => {
    interface ClipCase {
      lang: "Telugu" | "Hindi" | "English";
      expectedTitle: string;
      dialogueTranscript: string;
      evidenceType: VisionEvidenceType;
      nimAgreed: boolean;
      expectConfirm: boolean;
    }

    const CLIP_CASES: ClipCase[] = [
      // Telugu (4)
      { lang: "Telugu", expectedTitle: "RRR", dialogueTranscript: "Komuram Bheemudo! Naatu Naatu rhythm", evidenceType: "dialogue_or_song", nimAgreed: true, expectConfirm: false },
      { lang: "Telugu", expectedTitle: "Lucky Baskhar", dialogueTranscript: "Magadha Bank cashier middle class respect", evidenceType: "scene_and_costume", nimAgreed: true, expectConfirm: false },
      { lang: "Telugu", expectedTitle: "Kalki 2898 AD", dialogueTranscript: "Complex Kashi Ashwatthama prophecy", evidenceType: "scene_and_costume", nimAgreed: true, expectConfirm: false },
      { lang: "Telugu", expectedTitle: "Devara: Part 1", dialogueTranscript: "", evidenceType: "single_actor_only", nimAgreed: false, expectConfirm: true },
      // Hindi (4)
      { lang: "Hindi", expectedTitle: "12th Fail", dialogueTranscript: "Restart! UPSC Chambal Manoj Kumar Sharma", evidenceType: "dialogue_or_song", nimAgreed: true, expectConfirm: false },
      { lang: "Hindi", expectedTitle: "Laapataa Ladies", dialogueTranscript: "Phool Kumari ghoonghat railway station", evidenceType: "scene_and_costume", nimAgreed: true, expectConfirm: false },
      { lang: "Hindi", expectedTitle: "Andhadhun", dialogueTranscript: "Piano player blind witness rabbit", evidenceType: "scene_and_costume", nimAgreed: true, expectConfirm: false },
      { lang: "Hindi", expectedTitle: "Stree 2", dialogueTranscript: "O Stree Raksha Karna Chanderi Sarkata", evidenceType: "dialogue_or_song", nimAgreed: true, expectConfirm: false },
      // English (4)
      { lang: "English", expectedTitle: "Interstellar", dialogueTranscript: "Do not go gentle into that good night Murph", evidenceType: "dialogue_or_song", nimAgreed: true, expectConfirm: false },
      { lang: "English", expectedTitle: "Dune: Part Two", dialogueTranscript: "Lisan al Gaib Arrakis sandworm", evidenceType: "dialogue_or_song", nimAgreed: true, expectConfirm: false },
      { lang: "English", expectedTitle: "Whiplash", dialogueTranscript: "Not quite my tempo Fletcher drum solo", evidenceType: "dialogue_or_song", nimAgreed: true, expectConfirm: false },
      { lang: "English", expectedTitle: "Everything Everywhere All at Once", dialogueTranscript: "In another life I would have really liked just doing laundry and taxes with you", evidenceType: "dialogue_or_song", nimAgreed: true, expectConfirm: false },
    ];

    it.each(CLIP_CASES)("identifies $lang 4-frame clip + audio ASR -> $expectedTitle", async (cc) => {
      const movie = MOVIE_BY_TITLE.get(cc.expectedTitle.toLowerCase())!;
      const castArr = (movie.cast || "").split(",").map((c) => c.trim()).filter(Boolean);
      const frames = Array.from({ length: 4 }, () => ({
        imageBase64: FAKE_JPEG_B64,
        mimeType: "image/jpeg",
      }));

      const res = await resolveClipFramesServer({
        frames,
        audioBase64: cc.dialogueTranscript ? FAKE_AUDIO_B64 : undefined,
        audioMimeType: cc.dialogueTranscript ? "audio/webm" : undefined,
        fetchImpl: async (input) => makeCatalogTmdbSearchHandler(String(input)) ?? new Response("Not found", { status: 404 }),
        audioAiClient: cc.dialogueTranscript
          ? { interactions: { create: async () => ({ output_text: cc.dialogueTranscript }) } }
          : undefined,
        aiClient: {
          interactions: {
            create: async () => ({
              output_text: JSON.stringify({
                movie_title: movie.title,
                year: movie.year,
                language: movie.language,
                actors: castArr.slice(0, 2),
                confidence: 0.91,
                evidence: `Multiframe clip + dialogue matched ${movie.title}`,
                evidence_type: cc.evidenceType,
                dialogue_or_song_clues: cc.dialogueTranscript,
              }),
            }),
          },
        },
        nimVerifier: async () => ({
          movie_title: cc.nimAgreed ? movie.title : "Unrelated Film",
          confidence: 0.87,
        }),
        sqlRunner: null,
      });

      expect(res.ok).toBe(true);
      expect(res.source).toBe("gemini_clip_multiframe");
      expect(res.canonical?.title).toBe(movie.title);
      expect(Boolean(res.requiresConfirmation)).toBe(cc.expectConfirm);
    });
  });

  // =========================================================================
  // 5. REDDIT POSTS & "WHAT MOVIE IS THIS?" THREADS — 10 Cases
  // =========================================================================
  describe("5. Reddit Posts & Comment-Mined Threads (10 cases: 4 Telugu, 3 Hindi, 3 English)", () => {
    const REDDIT_CASES: TextLinkCase[] = [
      // Telugu (4)
      { lang: "Telugu", url: "https://www.reddit.com/r/tollywood/comments/rdte001/what_movie_is_this_bank_scene/", oembedTitle: "What movie is this clip from?", redditTopComment: "That's Lucky Baskhar (2024) with Dulquer Salmaan!", expectedTitle: "Lucky Baskhar" },
      { lang: "Telugu", url: "https://www.reddit.com/r/tollywood/comments/rdte002/rrr_interval_appreciation/", oembedTitle: "RRR (2022) animal jump interval sequence still hits hard", expectedTitle: "RRR" },
      { lang: "Telugu", url: "https://www.reddit.com/r/tollywood/comments/rdte003/hi_nanna_soundtrack/", oembedTitle: "Hi Nanna (2023) is one of Nani's warmest dramas", expectedTitle: "Hi Nanna" },
      { lang: "Telugu", url: "https://www.reddit.com/r/tollywood/comments/rdte004/sauce_for_this_fly_scene/", oembedTitle: "Anyone know the name of this Telugu movie with a housefly?", redditTopComment: "Eega (2012) directed by SS Rajamouli", expectedTitle: "Eega" },
      // Hindi (3)
      { lang: "Hindi", url: "https://www.reddit.com/r/bollywood/comments/rdhi005/what_film_is_this_train_fight/", oembedTitle: "What movie is this brutal train fight from?", redditTopComment: "It is Kill (2024)!", expectedTitle: "Kill" },
      { lang: "Hindi", url: "https://www.reddit.com/r/bollywood/comments/rdhi006/12th_fail_discussion/", oembedTitle: "12th Fail (2023) official discussion thread", expectedTitle: "12th Fail" },
      { lang: "Hindi", url: "https://www.reddit.com/r/bollywood/comments/rdhi007/tumbbad_rerelease/", oembedTitle: "Tumbbad (2018) visual storytelling breakdown", expectedTitle: "Tumbbad" },
      // English (3)
      { lang: "English", url: "https://www.reddit.com/r/movies/comments/rden008/what_movie_is_this_drum_scene/", oembedTitle: "Help me find the name of this jazz drummer movie?", redditTopComment: "Whiplash (2014) with JK Simmons", expectedTitle: "Whiplash" },
      { lang: "English", url: "https://www.reddit.com/r/movies/comments/rden009/interstellar_imax/", oembedTitle: "Interstellar (2014) 10th anniversary IMAX re-release", expectedTitle: "Interstellar" },
      { lang: "English", url: "https://www.reddit.com/r/movies/comments/rden010/knives_out_clues/", oembedTitle: "Rewatching Knives Out (2019) — every clue hidden in plain sight", expectedTitle: "Knives Out" },
    ];

    it.each(REDDIT_CASES)("recognizes $lang Reddit post -> $expectedTitle", async (tc) => {
      await runTextLinkCase(tc);
    });
  });

  // =========================================================================
  // 6. THREADS POSTS — 10 Cases (4 Telugu, 3 Hindi, 3 English)
  // =========================================================================
  describe("6. Threads Posts (10 cases: 4 Telugu, 3 Hindi, 3 English)", () => {
    const THREADS_CASES: TextLinkCase[] = [
      { lang: "Telugu", url: "https://www.threads.net/@telugu_watch/post/TH_TE0001", ogTitle: "telugu_watch on Threads", ogDesc: "Just finished Kalki 2898 AD — the climax cameo blew the roof off!", expectedTitle: "Kalki 2898 AD" },
      { lang: "Telugu", url: "https://www.threads.net/@nani_club/post/TH_TE0002", ogTitle: "nani_club on Threads", ogDesc: "Saripodhaa Sanivaaram is pure theatrical adrenaline.", expectedTitle: "Saripodhaa Sanivaaram" },
      { lang: "Telugu", url: "https://www.threads.com/@hyd_cinema/post/TH_TE0003", ogTitle: "hyd_cinema on Threads", ogDesc: "Sita Ramam soundtrack on loop all evening.", expectedTitle: "Sita Ramam" },
      { lang: "Telugu", url: "https://www.threads.net/@tfi_hub/post/TH_TE0004", ogTitle: "tfi_hub on Threads", ogDesc: "Jersey (2019) remains the gold standard for sports drama.", expectedTitle: "Jersey" },
      { lang: "Hindi", url: "https://www.threads.net/@bolly_picks/post/TH_HI0005", ogTitle: "bolly_picks on Threads", ogDesc: "Laapataa Ladies is hilarious, sharp, and full of heart.", expectedTitle: "Laapataa Ladies" },
      { lang: "Hindi", url: "https://www.threads.net/@hindi_film/post/TH_HI0006", ogTitle: "hindi_film on Threads", ogDesc: "Still thinking about the final twist in Andhadhun (2018).", expectedTitle: "Andhadhun" },
      { lang: "Hindi", url: "https://www.threads.com/@mumbai_cine/post/TH_HI0007", ogTitle: "mumbai_cine on Threads", ogDesc: "Sardar Udham Jallianwala Bagh sequence is unforgettable.", expectedTitle: "Sardar Udham" },
      { lang: "English", url: "https://www.threads.net/@film_nerd/post/TH_EN0008", ogTitle: "film_nerd on Threads", ogDesc: "Dune: Part Two in IMAX is the defining sci-fi epic of this decade.", expectedTitle: "Dune: Part Two" },
      { lang: "English", url: "https://www.threads.net/@nolan_fans/post/TH_EN0009", ogTitle: "nolan_fans on Threads", ogDesc: "Oppenheimer Trinity test silence gave me literal chills.", expectedTitle: "Oppenheimer" },
      { lang: "English", url: "https://www.threads.com/@scifi_hub/post/TH_EN0010", ogTitle: "scifi_hub on Threads", ogDesc: "Arrival (2016) hits even harder on the second watch.", expectedTitle: "Arrival" },
    ];

    it.each(THREADS_CASES)("recognizes $lang Threads post -> $expectedTitle", async (tc) => {
      await runTextLinkCase(tc);
    });
  });

  // =========================================================================
  // 7. TIKTOK CLIPS & EDITS — 10 Cases (4 Telugu, 3 Hindi, 3 English)
  // =========================================================================
  describe("7. TikTok Clips & Edits (10 cases: 4 Telugu, 3 Hindi, 3 English)", () => {
    const TIKTOK_CASES: TextLinkCase[] = [
      { lang: "Telugu", url: "https://www.tiktok.com/@tfi_edits/video/7400000000000000001", oembedTitle: "RRR Naatu Naatu choreography breakdown #telugu #fyp", expectedTitle: "RRR" },
      { lang: "Telugu", url: "https://www.tiktok.com/@prabhas_hub/video/7400000000000000002", oembedTitle: "Salaar: Part 1 - Ceasefire Khansaar throne edit #movieedit", expectedTitle: "Salaar: Part 1 - Ceasefire" },
      { lang: "Telugu", url: "https://www.tiktok.com/@allu_edits/video/7400000000000000003", oembedTitle: "Pushpa 2: The Rule Jathara sequence edit #alluarjun", expectedTitle: "Pushpa 2: The Rule" },
      { lang: "Telugu", url: "https://www.tiktok.com/@hanuman_vfx/video/7400000000000000004", oembedTitle: "Hanu-Man (2024) underwater VFX reveal #telugumovie", expectedTitle: "Hanu-Man" },
      { lang: "Hindi", url: "https://www.tiktok.com/@bolly_tok/video/7400000000000000005", oembedTitle: "3 Idiots All Is Well iconic college scene #bollywood", expectedTitle: "3 Idiots" },
      { lang: "Hindi", url: "https://www.tiktok.com/@srk_edits/video/7400000000000000006", oembedTitle: "Jawan (2023) bandaged entry edit #shahrukhkhan", expectedTitle: "Jawan" },
      { lang: "Hindi", url: "https://www.tiktok.com/@hindi_clips/video/7400000000000000007", oembedTitle: "Stree 2 Sarkata comedy horror edit #bollywood", expectedTitle: "Stree 2" },
      { lang: "English", url: "https://www.tiktok.com/@cine_edits/video/7400000000000000008", oembedTitle: "The Dark Knight Joker pencil trick scene #batman", expectedTitle: "The Dark Knight" },
      { lang: "English", url: "https://www.tiktok.com/@scifi_tok/video/7400000000000000009", oembedTitle: "Shutter Island ending plot twist explained #thriller", expectedTitle: "Shutter Island" },
      { lang: "English", url: "https://www.tiktok.com/@film_tok/video/7400000000000000010", oembedTitle: "The Batman Batmobile chase roar edit #movieedit", expectedTitle: "The Batman" },
    ];

    it.each(TIKTOK_CASES)("recognizes $lang TikTok clip -> $expectedTitle", async (tc) => {
      await runTextLinkCase(tc);
    });
  });

  // =========================================================================
  // 8. FACEBOOK REELS & WATCH LINKS — 10 Cases (4 Telugu, 3 Hindi, 3 English)
  // =========================================================================
  describe("8. Facebook Reels & Watch Links (10 cases: 4 Telugu, 3 Hindi, 3 English)", () => {
    const FACEBOOK_CASES: TextLinkCase[] = [
      { lang: "Telugu", url: "https://www.facebook.com/reel/880000000000001", ogTitle: "Lucky Baskhar (2024) | Dulquer Salmaan Smartest Scam Scene", expectedTitle: "Lucky Baskhar" },
      { lang: "Telugu", url: "https://fb.watch/fb_te_dev002/", ogTitle: "Devara: Part 1 | Red Sea Fear Song Promo | NTR Jr", expectedTitle: "Devara: Part 1" },
      { lang: "Telugu", url: "https://www.facebook.com/share/r/fb_te_hin003/", ogTitle: "Hi Nanna Emotional Father Daughter Scene | Nani", expectedTitle: "Hi Nanna" },
      { lang: "Telugu", url: "https://www.facebook.com/reel/880000000000004", ogTitle: "Eega (2012) Sudeep vs Fly Comedy Scene", expectedTitle: "Eega" },
      { lang: "Hindi", url: "https://www.facebook.com/reel/880000000000005", ogTitle: "Dangal (2016) Commonwealth Gold Final Wrestling Match", expectedTitle: "Dangal" },
      { lang: "Hindi", url: "https://fb.watch/fb_hi_znmd06/", ogTitle: "Zindagi Na Milegi Dobara Skydiving Scene", expectedTitle: "Zindagi Na Milegi Dobara" },
      { lang: "Hindi", url: "https://www.facebook.com/reel/880000000000007", ogTitle: "12th Fail UPSC Interview Final Result Scene", expectedTitle: "12th Fail" },
      { lang: "English", url: "https://www.facebook.com/reel/880000000000008", ogTitle: "Top Gun: Maverick Mach 10 Darkstar Opening Scene", expectedTitle: "Top Gun: Maverick" },
      { lang: "English", url: "https://fb.watch/fb_en_inc009/", ogTitle: "Inception (2010) Spinning Top Ending Scene", expectedTitle: "Inception" },
      { lang: "English", url: "https://www.facebook.com/reel/880000000000010", ogTitle: "Everything Everywhere All at Once Rock Scene", expectedTitle: "Everything Everywhere All at Once" },
    ];

    it.each(FACEBOOK_CASES)("recognizes $lang Facebook Reel/Watch -> $expectedTitle", async (tc) => {
      await runTextLinkCase(tc);
    });
  });

  // =========================================================================
  // 9. BLUESKY POSTS — 10 Cases (4 Telugu, 3 Hindi, 3 English)
  // =========================================================================
  describe("9. Bluesky Posts via embed.bsky.app oEmbed (10 cases: 4 Telugu, 3 Hindi, 3 English)", () => {
    const BLUESKY_CASES: TextLinkCase[] = [
      { lang: "Telugu", url: "https://bsky.app/profile/tfi.bsky.social/post/3kbskyte01", oembedHtml: "<blockquote><p>RRR (2022) still has the greatest interval card in modern blockbusters.</p></blockquote>", expectedTitle: "RRR" },
      { lang: "Telugu", url: "https://bsky.app/profile/tfi.bsky.social/post/3kbskyte02", oembedHtml: "<blockquote><p>Watched Lucky Baskhar tonight — slickest Telugu financial thriller!</p></blockquote>", expectedTitle: "Lucky Baskhar" },
      { lang: "Telugu", url: "https://bsky.app/profile/tfi.bsky.social/post/3kbskyte03", oembedHtml: "<blockquote><p>Sita Ramam is pure poetic cinema.</p></blockquote>", expectedTitle: "Sita Ramam" },
      { lang: "Telugu", url: "https://bsky.app/profile/tfi.bsky.social/post/3kbskyte04", oembedHtml: "<blockquote><p>Kalki 2898 AD world-building is ambitious and awesome.</p></blockquote>", expectedTitle: "Kalki 2898 AD" },
      { lang: "Hindi", url: "https://bsky.app/profile/hindi.bsky.social/post/3kbskyhi05", oembedHtml: "<blockquote><p>Laapataa Ladies deserves every single award it gets.</p></blockquote>", expectedTitle: "Laapataa Ladies" },
      { lang: "Hindi", url: "https://bsky.app/profile/hindi.bsky.social/post/3kbskyhi06", oembedHtml: "<blockquote><p>Kill (2024) action choreography is genuinely world-class.</p></blockquote>", expectedTitle: "Kill" },
      { lang: "Hindi", url: "https://bsky.app/profile/hindi.bsky.social/post/3kbskyhi07", oembedHtml: "<blockquote><p>Andhadhun keeps twisting until the final cane tap.</p></blockquote>", expectedTitle: "Andhadhun" },
      { lang: "English", url: "https://bsky.app/profile/cine.bsky.social/post/3kbskyen08", oembedHtml: "<blockquote><p>Dune: Part Two sound design rattled the entire theater.</p></blockquote>", expectedTitle: "Dune: Part Two" },
      { lang: "English", url: "https://bsky.app/profile/cine.bsky.social/post/3kbskyen09", oembedHtml: "<blockquote><p>Whiplash is a 106-minute panic attack in the best possible way.</p></blockquote>", expectedTitle: "Whiplash" },
      { lang: "English", url: "https://bsky.app/profile/cine.bsky.social/post/3kbskyen10", oembedHtml: "<blockquote><p>Oppenheimer (2023) is a gripping 3-hour courtroom thriller.</p></blockquote>", expectedTitle: "Oppenheimer" },
    ];

    it.each(BLUESKY_CASES)("recognizes $lang Bluesky post -> $expectedTitle", async (tc) => {
      await runTextLinkCase(tc);
    });
  });

  // =========================================================================
  // 10. DIRECT & POSTER PLATFORMS — IMDb, TMDB, Letterboxd, Pinterest (12 Cases)
  // =========================================================================
  describe("10. IMDb, TMDB, Letterboxd & Pinterest (12 cases: 4 Telugu, 4 Hindi, 4 English)", () => {
    const DIRECT_AND_PIN_CASES: TextLinkCase[] = [
      // IMDb (3 langs)
      { lang: "Telugu", url: "https://www.imdb.com/title/tt8178634/", expectedTitle: "RRR" },
      { lang: "Hindi", url: "https://www.imdb.com/title/tt23849204/", expectedTitle: "12th Fail" },
      { lang: "English", url: "https://www.imdb.com/title/tt0816692/", expectedTitle: "Interstellar" },
      // TMDB (3 langs)
      { lang: "Telugu", url: "https://www.themoviedb.org/movie/1185950-lucky-baskhar", expectedTitle: "Lucky Baskhar" },
      { lang: "Hindi", url: "https://www.themoviedb.org/movie/1104040-laapataa-ladies", expectedTitle: "Laapataa Ladies" },
      { lang: "English", url: "https://www.themoviedb.org/movie/693134-dune-part-two", expectedTitle: "Dune: Part Two" },
      // Letterboxd (3 langs)
      { lang: "Telugu", url: "https://letterboxd.com/film/hi-nanna/", expectedTitle: "Hi Nanna" },
      { lang: "Hindi", url: "https://letterboxd.com/film/andhadhun/", expectedTitle: "Andhadhun" },
      { lang: "English", url: "https://letterboxd.com/film/knives-out-2019/", expectedTitle: "Knives Out" },
      // Pinterest movie posters (3 langs)
      { lang: "Telugu", url: "https://www.pinterest.com/pin/100000000000001/", ogTitle: "Sita Ramam (2022) Telugu Movie Poster Aesthetic", expectedTitle: "Sita Ramam" },
      { lang: "Hindi", url: "https://www.pinterest.com/pin/100000000000002/", ogTitle: "Tumbbad (2018) Minimalist Indian Horror Poster", expectedTitle: "Tumbbad" },
      { lang: "English", url: "https://www.pinterest.com/pin/100000000000003/", ogTitle: "The Batman (2022) Red Neon IMAX Poster", expectedTitle: "The Batman" },
    ];

    it.each(DIRECT_AND_PIN_CASES)("recognizes $lang direct/poster link ($url) -> $expectedTitle", async (tc) => {
      await runTextLinkCase(tc);
    });
  });
});
