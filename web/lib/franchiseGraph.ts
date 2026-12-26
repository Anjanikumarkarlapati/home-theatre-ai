import type { Movie } from "@/lib/types";

export interface FranchiseResolution {
  franchiseKey: string;
  franchiseLabel: string;
  movies: Movie[];
}

interface FranchiseRule {
  key: string;
  label: string;
  pattern: RegExp;
}

const FRANCHISE_RULES: FranchiseRule[] = [
  {
    key: "dc_universe",
    label: "DC & Batman Universe",
    pattern:
      /(?<!\w)(?:batman|dark knight|joker|man of steel|justice league|wonder woman|aquaman|suicide squad|the flash|shazam|black adam|blue beetle|the penguin)(?!\w)/i,
  },
  {
    key: "marvel_mcu",
    label: "Marvel Universe",
    pattern:
      /(?<!\w)(?:avengers|iron man|captain america|thor|guardians of the galaxy|black panther|doctor strange|deadpool|wolverine|spider-man|venom|shang-chi|eternals|ant-man|captain marvel|black widow)(?!\w)/i,
  },
  { key: "dune", label: "Dune Saga", pattern: /(?<!\w)dune(?::|\s|$)/i },
  { key: "kingsman", label: "Kingsman Franchise", pattern: /(?<!\w)(?:kingsman|the king's man|argylle)(?!\w)/i },
  { key: "john_wick", label: "John Wick Universe", pattern: /(?<!\w)(?:john wick|ballerina)(?!\w)/i },
  { key: "mission_impossible", label: "Mission: Impossible", pattern: /(?<!\w)mission:\s*impossible(?!\w)/i },
  { key: "fast_furious", label: "Fast & Furious", pattern: /(?<!\w)(?:fast & furious|fast x|f9|fate of the furious|hobbs & shaw)(?!\w)/i },
  { key: "james_bond", label: "James Bond (007)", pattern: /(?<!\w)(?:casino royale|quantum of solace|skyfall|spectre|no time to die)(?!\w)/i },
  { key: "avatar", label: "Avatar Saga", pattern: /(?<!\w)avatar(?::|\s|$)/i },
  { key: "mad_max", label: "Mad Max Saga", pattern: /(?<!\w)(?:mad max|furiosa)(?!\w)/i },
  { key: "harry_potter", label: "Wizarding World", pattern: /(?<!\w)(?:harry potter|fantastic beasts)(?!\w)/i },
  { key: "lotr", label: "Middle-earth", pattern: /(?<!\w)(?:lord of the rings|the hobbit)(?!\w)/i },
  { key: "planet_of_the_apes", label: "Planet of the Apes", pattern: /(?<!\w)planet of the apes(?!\w)/i },
  { key: "baahubali", label: "Baahubali Saga", pattern: /(?<!\w)baahubali|bahubali(?!\w)/i },
  { key: "kgf", label: "K.G.F Universe", pattern: /(?<!\w)k\.?g\.?f(?::|\s|$)/i },
  { key: "pushpa", label: "Pushpa Saga", pattern: /(?<!\w)pushpa(?::|\s|$)/i },
  { key: "hit_universe", label: "HIT Universe", pattern: /(?<!\w)hit:\s*the\s*(?:first|second|third)\s*case(?!\w)/i },
  { key: "lcu", label: "Lokesh Cinematic Universe", pattern: /(?<!\w)(?:kaithi|vikram|leo)(?!\w)/i },
  { key: "yrf_spy", label: "YRF Spy Universe", pattern: /(?<!\w)(?:ek tha tiger|tiger zinda hai|tiger 3|pathaan|war|war 2)(?!\w)/i },
  { key: "cop_universe", label: "Cop Universe", pattern: /(?<!\w)(?:singham|simmba|sooryavanshi)(?!\w)/i },
  { key: "maddock_horror", label: "Maddock Supernatural Universe", pattern: /(?<!\w)(?:stree|bhediya|munjya)(?!\w)/i },
  { key: "drishyam", label: "Drishyam Series", pattern: /(?<!\w)drishyam(?!\w)/i },
  { key: "dhoom", label: "Dhoom Series", pattern: /(?<!\w)dhoom(?!\w)/i },
  { key: "don", label: "Don Series", pattern: /(?<!\w)don(?:\s*2|\s*3|$)/i },
  { key: "hera_pheri", label: "Hera Pheri Series", pattern: /(?<!\w)hera pheri(?!\w)/i },
  { key: "karthikeya", label: "Karthikeya Series", pattern: /(?<!\w)karthikeya(?!\w)/i },
];

export function isMovieEntry(movie: Movie): boolean {
  const mt = String(movie.media_type || "movie").trim().toLowerCase();
  return mt === "movie" || mt === "film" || mt === "";
}

/**
 * Resolves verified franchise peers strictly for movies (never TV series).
 * Tier 1: exact TMDB `collection_id`. Tier 2: curated multi-collection cinematic universe rules.
 */
export function resolveMovieFranchise(
  anchor: Movie,
  catalog: Movie[]
): FranchiseResolution | null {
  if (!isMovieEntry(anchor)) return null;

  const anchorTitle = String(anchor.title || "").trim();
  const anchorOrig = String(anchor.original_title || "").trim();
  const matchBlob = `${anchorTitle} ${anchorOrig} ${anchor.collection_name || ""}`;

  // Tier 1: TMDB collection_id
  if (typeof anchor.collection_id === "number" && anchor.collection_id > 0) {
    const colPeers = catalog
      .filter(
        (m) =>
          m.id !== anchor.id &&
          isMovieEntry(m) &&
          m.collection_id === anchor.collection_id
      )
      .sort((a, b) => (Number(a.year) || 0) - (Number(b.year) || 0));
    if (colPeers.length > 0) {
      return {
        franchiseKey: `tmdb_col_${anchor.collection_id}`,
        franchiseLabel: anchor.collection_name || "Same Franchise",
        movies: colPeers,
      };
    }
  }

  // Tier 2: Curated cinematic universe / multi-reboot franchise graph
  const matchedRule = FRANCHISE_RULES.find((rule) => rule.pattern.test(matchBlob));
  if (!matchedRule) return null;

  const peers = catalog
    .filter((m) => {
      if (m.id === anchor.id || !isMovieEntry(m)) return false;
      const blob = `${m.title || ""} ${m.original_title || ""} ${m.collection_name || ""}`;
      if (!matchedRule.pattern.test(blob)) return false;
      // Avoid matching generic "War" against "World War" / "Star Wars"
      if (matchedRule.key === "yrf_spy" && /\b(?:world war|star wars|civil war|infinity war|cold war)\b/i.test(blob)) {
        return false;
      }
      if (matchedRule.key === "lcu" && m.lang_code !== "ta" && m.lang_code !== "te" && m.lang_code !== "ml") {
        return false;
      }
      if (matchedRule.key === "don" && m.lang_code !== "hi") {
        return false;
      }
      return true;
    })
    .sort((a, b) => (Number(a.year) || 0) - (Number(b.year) || 0));

  if (peers.length === 0) return null;
  return {
    franchiseKey: matchedRule.key,
    franchiseLabel: matchedRule.label,
    movies: peers,
  };
}
