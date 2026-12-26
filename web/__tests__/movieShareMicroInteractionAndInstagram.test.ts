import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { parseMovieShareFromSearch } from "@/lib/movieShareLink";

const encode = (obj: Record<string, unknown>) =>
  Buffer.from(JSON.stringify(obj), "utf-8").toString("base64url");

describe("Task 4.3: Shared Movie Attribution Micro-Interaction & S-2 TMDB Image Lock", () => {
  it("strips non-TMDB tracking poster/backdrop URLs from ?rec= payloads (S-2)", () => {
    const payload = encode({
      v: 1,
      id: 414906,
      mt: "movie",
      from: "Anjani",
      title: "The Batman",
      year: "2022",
      lang_code: "en",
      genres: ["Crime"],
      moods: ["dark"],
      platforms: ["JioHotstar"],
      poster_url: "https://evil-tracker.example/pixel.png",
      backdrop_url: "https://evil-tracker.example/bg.jpg",
    });
    const parsed = parseMovieShareFromSearch(`?rec=${payload}`);
    expect(parsed).not.toBeNull();
    expect(parsed!.poster_url).toBeUndefined();
    expect(parsed!.backdrop_url).toBeUndefined();

    const okPayload = encode({
      v: 1,
      id: 414906,
      mt: "movie",
      from: "Anjani",
      title: "The Batman",
      year: "2022",
      lang_code: "en",
      genres: ["Crime"],
      moods: ["dark"],
      platforms: ["JioHotstar"],
      poster_url: "https://image.tmdb.org/t/p/w500/74xTEgt7R36Fpooo50r9T25onhq.jpg",
    });
    expect(parseMovieShareFromSearch(`?rec=${okPayload}`)?.poster_url).toContain(
      "https://image.tmdb.org/t/p/"
    );
  });

  it("renders exact user-requested attribution and watchlist micro-interaction copy", () => {
    const src = readFileSync(
      resolve(__dirname, "../components/RecommendedMoviePrompt.tsx"),
      "utf-8"
    );
    expect(src).toContain("user sent you a");
    expect(src).toContain("to suit your taste");
    expect(src).toContain("Shall we add the movie to the watchlist? It was recommended by the");
  });
});
