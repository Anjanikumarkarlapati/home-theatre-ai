import { getOriginalLanguage, isDubbedIntoTelugu } from "@/lib/artworkSegregation";
import { dedupeCanonicalEntities } from "@/lib/canonicalEntity";
import { fastNormalize, splitPeopleFast } from "@/lib/catalogIndex";
import type { Movie } from "@/lib/types";

export interface FranchiseResolution {
  franchiseKey: string;
  franchiseLabel: string;
  movies: Movie[];
  tier: 1 | 2 | 3;
}

interface FranchiseRule {
  key: string;
  label: string;
  pattern: RegExp;
  /** Optional allowed original languages (plus Telugu-dubbed variants when "te" is allowed) */
  allowedLangs?: readonly string[];
  /** Optional negative collision guard regex */
  excludePattern?: RegExp;
}

const FRANCHISE_RULES: FranchiseRule[] = [
  // --- Telugu & South Indian Cinematic Universes & Sagas ---
  { key: "baahubali", label: "Baahubali Saga", pattern: /(?<!\w)(?:baahubali|bahubali)(?!\w)/i },
  { key: "pushpa", label: "Pushpa Saga", pattern: /(?<!\w)pushpa(?::|\s|$)/i },
  {
    key: "kgf_salaar",
    label: "Prashanth Neel Universe (K.G.F & Salaar)",
    pattern: /(?<!\w)(?:k\.?g\.?f|salaar)(?::|\s|$)/i,
  },
  {
    key: "hit_universe",
    label: "HIT Universe",
    pattern: /(?<!\w)hit:\s*the\s*(?:first|second|third|fourth)\s*case(?!\w)/i,
  },
  {
    key: "lcu",
    label: "Lokesh Cinematic Universe",
    pattern: /(?<!\w)(?:kaithi|vikram|leo)(?!\w)/i,
    allowedLangs: ["ta", "te", "ml"],
    excludePattern: /\b(?:vikram vedha|vikramarkudu|vikramaditya|leo tolstoy)\b/i,
  },
  {
    key: "pvcu",
    label: "Prasanth Varma Cinematic Universe",
    pattern: /(?<!\w)(?:hanu-?man|jai hanuman|adhira)(?!\w)/i,
    allowedLangs: ["te", "hi"],
  },
  { key: "devara", label: "Devara Saga", pattern: /(?<!\w)devara(?::|\s|$)/i, allowedLangs: ["te"] },
  { key: "kalki", label: "Kalki 2898 AD Universe", pattern: /(?<!\w)kalki\s*2898(?!\w)/i },
  {
    key: "tillu",
    label: "Tillu Series",
    pattern: /(?<!\w)(?:dj tillu|tillu square|tillu cube)(?!\w)/i,
    allowedLangs: ["te"],
  },
  { key: "karthikeya", label: "Karthikeya Series", pattern: /(?<!\w)karthikeya(?!\w)/i, allowedLangs: ["te"] },
  {
    key: "goodachari",
    label: "Goodachari Spy Series",
    pattern: /(?<!\w)(?:goodachari|g2)(?!\w)/i,
    allowedLangs: ["te"],
  },
  {
    key: "f_series",
    label: "F2 / F3 Comedy Series",
    pattern: /(?<!\w)f[23]:\s*fun/i,
    allowedLangs: ["te"],
  },
  {
    key: "mathu_vadalara",
    label: "Mathu Vadalara Series",
    pattern: /(?<!\w)mathu vadalara(?!\w)/i,
    allowedLangs: ["te"],
  },
  { key: "kantara", label: "Kantara Saga", pattern: /(?<!\w)kantara(?!\w)/i },
  { key: "polimera", label: "Polimera Series", pattern: /(?<!\w)(?:maa oori )?polimera(?!\w)/i, allowedLangs: ["te"] },
  { key: "akhanda", label: "Akhanda Series", pattern: /(?<!\w)akhanda(?!\w)/i, allowedLangs: ["te"] },
  { key: "arya_te", label: "Arya Series", pattern: /(?<!\w)arya(?:\s*2|$)/i, allowedLangs: ["te"] },
  { key: "bimbisara", label: "Bimbisara Series", pattern: /(?<!\w)bimbisara(?!\w)/i, allowedLangs: ["te"] },
  {
    key: "gabbar_singh",
    label: "Gabbar Singh Series",
    pattern: /(?<!\w)(?:sardaar\s+)?gabbar singh(?!\w)/i,
    allowedLangs: ["te"],
  },
  {
    key: "drishyam",
    label: "Drishyam Series",
    pattern: /(?<!\w)(?:drishyam|drushyam)(?!\w)/i,
  },
  { key: "ponniyin_selvan", label: "Ponniyin Selvan Saga", pattern: /(?<!\w)ponniyin selvan(?!\w)/i },
  { key: "lucifer_ml", label: "Lucifer / Empuraan Saga", pattern: /(?<!\w)(?:lucifer|l2:\s*empuraan|empuraan)(?!\w)/i, allowedLangs: ["ml", "te"] },

  // --- Hindi Cinematic Universes & Franchises ---
  {
    key: "yrf_spy",
    label: "YRF Spy Universe",
    pattern: /(?<!\w)(?:ek tha tiger|tiger zinda hai|tiger 3|pathaan|war|war 2|alpha)(?!\w)/i,
    allowedLangs: ["hi"],
    excludePattern: /\b(?:world war|star wars|civil war|infinity war|cold war|art of war|war horse|war dogs|alpha dog)\b/i,
  },
  {
    key: "cop_universe",
    label: "Rohit Shetty Cop Universe",
    pattern: /(?<!\w)(?:singham|simmba|sooryavanshi)(?!\w)/i,
    allowedLangs: ["hi", "ta", "te"],
  },
  {
    key: "maddock_horror",
    label: "Maddock Supernatural Universe",
    pattern: /(?<!\w)(?:stree|bhediya|munjya|thama)(?!\w)/i,
    allowedLangs: ["hi"],
  },
  { key: "dhoom", label: "Dhoom Series", pattern: /(?<!\w)dhoom(?!\w)/i, allowedLangs: ["hi"] },
  { key: "don", label: "Don Series", pattern: /(?<!\w)don(?:\s*2|\s*3|$)/i, allowedLangs: ["hi"] },
  { key: "hera_pheri", label: "Hera Pheri Series", pattern: /(?<!\w)(?:phir\s+)?hera pheri(?!\w)/i, allowedLangs: ["hi"] },
  {
    key: "krrish",
    label: "Krrish Superhero Series",
    pattern: /(?<!\w)(?:koi\.{0,3}\s*mil gaya|krrish)(?!\w)/i,
    allowedLangs: ["hi"],
  },
  { key: "bhool_bhulaiyaa", label: "Bhool Bhulaiyaa Series", pattern: /(?<!\w)bhool bhulaiyaa(?!\w)/i, allowedLangs: ["hi"] },
  { key: "golmaal", label: "Golmaal Series", pattern: /(?<!\w)golmaal(?!\w)/i, allowedLangs: ["hi"] },
  { key: "housefull", label: "Housefull Series", pattern: /(?<!\w)housefull(?!\w)/i, allowedLangs: ["hi"] },
  { key: "munna_bhai", label: "Munna Bhai Series", pattern: /(?<!\w)(?:munna bhai|lage raho munna bhai)(?!\w)/i, allowedLangs: ["hi"] },
  { key: "wasseypur", label: "Gangs of Wasseypur", pattern: /(?<!\w)gangs of wasseypur(?!\w)/i, allowedLangs: ["hi"] },
  { key: "baaghi", label: "Baaghi Series", pattern: /(?<!\w)baaghi(?!\w)/i, allowedLangs: ["hi"] },
  { key: "race_hi", label: "Race Series", pattern: /(?<!\w)race(?:\s*2|\s*3|$)/i, allowedLangs: ["hi"] },
  { key: "jolly_llb", label: "Jolly LLB Series", pattern: /(?<!\w)jolly llb(?!\w)/i, allowedLangs: ["hi"] },
  { key: "omg_hi", label: "OMG Series", pattern: /(?<!\w)(?:omg|oh my god)(?:\s*2|:|\s|$)/i, allowedLangs: ["hi"] },
  { key: "tanu_weds_manu", label: "Tanu Weds Manu Series", pattern: /(?<!\w)tanu weds manu(?!\w)/i, allowedLangs: ["hi"] },
  { key: "mardaani", label: "Mardaani Series", pattern: /(?<!\w)mardaani(?!\w)/i, allowedLangs: ["hi"] },
  { key: "raid_hi", label: "Raid Series", pattern: /(?<!\w)raid(?:\s*2|$)/i, allowedLangs: ["hi"] },
  { key: "welcome_hi", label: "Welcome Series", pattern: /(?<!\w)welcome(?:\s+back|\s+to the jungle|$)/i, allowedLangs: ["hi"] },
  { key: "fukrey", label: "Fukrey Series", pattern: /(?<!\w)fukrey(?!\w)/i, allowedLangs: ["hi"] },
  { key: "kahaani", label: "Kahaani Series", pattern: /(?<!\w)kahaani(?!\w)/i, allowedLangs: ["hi"] },
  { key: "aashiqui", label: "Aashiqui Series", pattern: /(?<!\w)aashiqui(?!\w)/i, allowedLangs: ["hi"] },

  // --- English / Hollywood Cinematic Universes & Franchises ---
  {
    key: "dc_universe",
    label: "DC & Batman Universe",
    pattern:
      /(?<!\w)(?:batman|dark knight|joker|man of steel|justice league|wonder woman|aquaman|suicide squad|the flash|shazam|black adam|blue beetle|the penguin)(?!\w)/i,
  },
  {
    key: "spider_verse",
    label: "Spider-Verse Saga",
    pattern: /(?<!\w)spider-?man:\s*(?:into|across|beyond)\s+the\s+spider-?verse(?!\w)/i,
  },
  {
    key: "marvel_mcu",
    label: "Marvel Universe",
    pattern:
      /(?<!\w)(?:avengers|iron man|captain america|thor|guardians of the galaxy|black panther|doctor strange|deadpool|wolverine|x-men|logan|spider-man|venom|shang-chi|eternals|ant-man|captain marvel|black widow|thunderbolts|fantastic four)(?!\w)/i,
  },
  { key: "dune", label: "Dune Saga", pattern: /(?<!\w)dune(?::|\s|$)/i },
  { key: "kingsman", label: "Kingsman Franchise", pattern: /(?<!\w)(?:kingsman|the king's man|argylle)(?!\w)/i },
  { key: "john_wick", label: "John Wick Universe", pattern: /(?<!\w)(?:john wick|ballerina)(?!\w)/i },
  { key: "mission_impossible", label: "Mission: Impossible", pattern: /(?<!\w)mission:\s*impossible(?!\w)/i },
  {
    key: "fast_furious",
    label: "Fast & Furious",
    pattern: /(?<!\w)(?:fast & furious|fast and furious|fast five|fast x|f9|fate of the furious|hobbs & shaw|2 fast 2 furious|tokyo drift)(?!\w)/i,
  },
  {
    key: "james_bond",
    label: "James Bond (007)",
    pattern: /(?<!\w)(?:casino royale|quantum of solace|skyfall|spectre|no time to die|die another day)(?!\w)/i,
  },
  { key: "avatar", label: "Avatar Saga", pattern: /(?<!\w)avatar(?::|\s|$)/i },
  { key: "mad_max", label: "Mad Max Saga", pattern: /(?<!\w)(?:mad max|furiosa)(?!\w)/i },
  { key: "harry_potter", label: "Wizarding World", pattern: /(?<!\w)(?:harry potter|fantastic beasts)(?!\w)/i },
  { key: "lotr", label: "Middle-earth", pattern: /(?<!\w)(?:lord of the rings|the hobbit)(?!\w)/i },
  { key: "planet_of_the_apes", label: "Planet of the Apes", pattern: /(?<!\w)planet of the apes(?!\w)/i },
  { key: "matrix", label: "The Matrix Saga", pattern: /(?<!\w)the matrix(?!\w)/i },
  { key: "star_wars", label: "Star Wars Saga", pattern: /(?<!\w)(?:star wars|rogue one|solo:\s*a star wars)(?!\w)/i },
  { key: "jurassic", label: "Jurassic Park & World", pattern: /(?<!\w)jurassic\s+(?:park|world)(?!\w)/i },
  { key: "toy_story", label: "Toy Story Series", pattern: /(?<!\w)toy story(?!\w)/i },
  { key: "kung_fu_panda", label: "Kung Fu Panda", pattern: /(?<!\w)kung fu panda(?!\w)/i },
  { key: "httyd", label: "How to Train Your Dragon", pattern: /(?<!\w)how to train your dragon(?!\w)/i },
  { key: "shrek", label: "Shrek Universe", pattern: /(?<!\w)(?:shrek|puss in boots)(?!\w)/i },
  { key: "incredibles", label: "The Incredibles", pattern: /(?<!\w)incredibles(?!\w)/i },
  { key: "frozen", label: "Frozen Series", pattern: /(?<!\w)frozen(?:\s*(?:ii|2)|$)/i, allowedLangs: ["en"] },
  { key: "despicable_me", label: "Despicable Me & Minions", pattern: /(?<!\w)(?:despicable me|minions)(?!\w)/i },
  { key: "transformers", label: "Transformers Saga", pattern: /(?<!\w)(?:transformers|bumblebee)(?!\w)/i },
  {
    key: "conjuring",
    label: "The Conjuring Universe",
    pattern: /(?<!\w)(?:the conjuring|annabelle|the nun)(?!\w)/i,
  },
  { key: "insidious", label: "Insidious Series", pattern: /(?<!\w)insidious(?!\w)/i },
  {
    key: "knives_out",
    label: "Knives Out Mysteries",
    pattern: /(?<!\w)(?:knives out|glass onion|wake up dead man)(?!\w)/i,
  },
  { key: "top_gun", label: "Top Gun Series", pattern: /(?<!\w)top gun(?!\w)/i },
  { key: "blade_runner", label: "Blade Runner", pattern: /(?<!\w)blade runner(?!\w)/i },
  { key: "terminator", label: "Terminator Saga", pattern: /(?<!\w)terminator(?!\w)/i },
  { key: "alien_saga", label: "Alien Saga", pattern: /(?<!\w)(?:alien:\s*|aliens|prometheus|alien vs)(?!\w)/i },
  {
    key: "monsterverse",
    label: "MonsterVerse",
    pattern: /(?<!\w)(?:godzilla|kong:\s*skull island)(?!\w)/i,
    allowedLangs: ["en", "ja"],
  },
  { key: "pirates_caribbean", label: "Pirates of the Caribbean", pattern: /(?<!\w)pirates of the caribbean(?!\w)/i },
  { key: "bourne", label: "Jason Bourne Series", pattern: /(?<!\w)(?:bourne identity|bourne supremacy|bourne ultimatum|bourne legacy|jason bourne)(?!\w)/i },
  { key: "equalizer", label: "The Equalizer Series", pattern: /(?<!\w)the equalizer(?!\w)/i },
  { key: "hunger_games", label: "The Hunger Games", pattern: /(?<!\w)hunger games(?!\w)/i },
  { key: "scream", label: "Scream Series", pattern: /(?<!\w)scream(?:\s*(?:ii|iii|iv|v|vi|[2-6])|$)/i, allowedLangs: ["en"] },
  { key: "quiet_place", label: "A Quiet Place Series", pattern: /(?<!\w)a quiet place(?!\w)/i },
  { key: "bad_boys", label: "Bad Boys Series", pattern: /(?<!\w)bad boys(?!\w)/i },
  { key: "inside_out", label: "Inside Out Series", pattern: /(?<!\w)inside out(?!\w)/i },
  { key: "deadpool_xmen", label: "X-Men & Deadpool", pattern: /(?<!\w)(?:x-men|deadpool|wolverine|logan)(?!\w)/i },
];

const GENERIC_STEMS = new Set([
  "love", "life", "king", "hero", "dark", "night", "fire", "game", "home",
  "time", "last", "first", "good", "bad", "real", "true", "best", "lost",
  "dead", "wild", "free", "blue", "black", "white", "red", "gold", "star",
  "city", "road", "house", "room", "man", "woman", "girl", "boy", "baby",
  "the", "one", "two", "three", "part", "chapter", "movie", "film", "story",
]);

const SEQUEL_MARKER_RE =
  /(?:\s*[:–—-]\s*(?:part|chapter|vol\.?|volume|episode|book)\s*(?:[1-9]|i{1,3}|iv|one|two|three|the beginning|the conclusion|the rise|the rule|returns|reloaded|revolutions|forever|reborn|resurrections|legacy|awakens|rising|origin|origins|day one|afterlife|reckoning).*|\s+(?:part|chapter)\s*(?:[1-9]|i{1,3}|iv|one|two|three)\b.*|\s+(?:[2-9]|ii|iii|iv|v|square|cube|returns|forever|again|reloaded)\b.*|\s*[:–—-]\s+.+)$/i;

export function isMovieEntry(movie: Movie): boolean {
  const mt = String(movie.media_type || "movie").trim().toLowerCase();
  return mt === "movie" || mt === "film" || mt === "";
}

function matchesAllowedLang(movie: Movie, allowedLangs?: readonly string[]): boolean {
  if (!allowedLangs || allowedLangs.length === 0) return true;
  const orig = getOriginalLanguage(movie);
  const langCode = (movie.lang_code || "").trim().toLowerCase();
  if (allowedLangs.includes(orig) || allowedLangs.includes(langCode)) return true;
  if (allowedLangs.includes("te") && isDubbedIntoTelugu(movie)) return true;
  return false;
}

function extractTitleStem(title: string): { stem: string; hasSequelCue: boolean } {
  const raw = String(title || "").trim();
  const hasSequelCue =
    /(?:\b(?:part|chapter)\s*(?:[1-9]|i{1,3}|iv|one|two|three)\b|\b(?:[2-9]|ii|iii|iv|square|returns|reloaded|again)\b|:\s*)/i.test(
      raw
    );
  const stripped = raw.replace(SEQUEL_MARKER_RE, "").trim();
  const stem = fastNormalize(stripped || raw).replace(/^the\s+/, "").trim();
  return { stem, hasSequelCue };
}

function hasCastOrDirectorOverlap(a: Movie, b: Movie): boolean {
  const dirsA = new Set(splitPeopleFast(a.director).map((d) => fastNormalize(d)));
  if (dirsA.size > 0) {
    for (const d of splitPeopleFast(b.director)) {
      if (dirsA.has(fastNormalize(d))) return true;
    }
  }
  const castA = new Set(splitPeopleFast(a.cast).slice(0, 5).map((c) => fastNormalize(c)));
  if (castA.size > 0) {
    for (const c of splitPeopleFast(b.cast).slice(0, 5)) {
      if (castA.has(fastNormalize(c))) return true;
    }
  }
  return false;
}

function languagesCompatibleForSequel(a: Movie, b: Movie): boolean {
  const la = getOriginalLanguage(a);
  const lb = getOriginalLanguage(b);
  if (!la || !lb) return true;
  if (la === lb) return true;
  // Allow Telugu original + Telugu-dubbed peer (e.g., pan-India bilinguals)
  if ((la === "te" && isDubbedIntoTelugu(b)) || (lb === "te" && isDubbedIntoTelugu(a))) {
    return true;
  }
  return false;
}

function toTitleCase(input: string): string {
  return input
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

function dedupeAndSortSaga(peers: Movie[], anchor: Movie): Movie[] {
  const prefLang = getOriginalLanguage(anchor) || anchor.lang_code || null;
  const deduped = dedupeCanonicalEntities(peers, prefLang);
  return deduped
    .filter((m) => m.id !== anchor.id)
    .sort((a, b) => (Number(a.year) || 0) - (Number(b.year) || 0) || a.id - b.id);
}

interface FranchiseCatalogIndex {
  byCollectionId: Map<number, Movie[]>;
  byRuleKey: Map<string, Movie[]>;
  byStem: Map<string, Array<{ movie: Movie; hasSequelCue: boolean }>>;
}

const FRANCHISE_CATALOG_INDEX_CACHE = new WeakMap<Movie[], FranchiseCatalogIndex>();

function getFranchiseCatalogIndex(catalog: Movie[]): FranchiseCatalogIndex {
  const cached = FRANCHISE_CATALOG_INDEX_CACHE.get(catalog);
  if (cached) return cached;

  const byCollectionId = new Map<number, Movie[]>();
  const byRuleKey = new Map<string, Movie[]>();
  const byStem = new Map<string, Array<{ movie: Movie; hasSequelCue: boolean }>>();

  for (let i = 0; i < catalog.length; i++) {
    const m = catalog[i];
    if (!isMovieEntry(m)) continue;

    if (typeof m.collection_id === "number" && m.collection_id > 0) {
      let arr = byCollectionId.get(m.collection_id);
      if (!arr) {
        arr = [];
        byCollectionId.set(m.collection_id, arr);
      }
      arr.push(m);
    }

    const blob = `${m.title || ""} ${m.original_title || ""} ${m.collection_name || ""}`;
    for (let r = 0; r < FRANCHISE_RULES.length; r++) {
      const rule = FRANCHISE_RULES[r];
      if (!rule.pattern.test(blob)) continue;
      if (rule.excludePattern && rule.excludePattern.test(blob)) continue;
      if (!matchesAllowedLang(m, rule.allowedLangs)) continue;
      let arr = byRuleKey.get(rule.key);
      if (!arr) {
        arr = [];
        byRuleKey.set(rule.key, arr);
      }
      arr.push(m);
    }

    const stemInfo = extractTitleStem(m.title || "");
    if (stemInfo.stem.length >= 4 && !GENERIC_STEMS.has(stemInfo.stem)) {
      let arr = byStem.get(stemInfo.stem);
      if (!arr) {
        arr = [];
        byStem.set(stemInfo.stem, arr);
      }
      arr.push({ movie: m, hasSequelCue: stemInfo.hasSequelCue });
    }
  }

  const built: FranchiseCatalogIndex = { byCollectionId, byRuleKey, byStem };
  FRANCHISE_CATALOG_INDEX_CACHE.set(catalog, built);
  return built;
}

/**
 * Resolves verified franchise & cinematic universe peers strictly for movies (never TV series).
 * - Tier 1: TMDB `collection_id` (merged with Tier 2 cinematic universe when a multi-collection universe applies, e.g., DC / MCU / LCU / YRF Spy).
 * - Tier 2: 70+ curated Telugu, Hindi, and English cinematic universe rules with language & collision guards.
 * - Tier 3: Algorithmic title-stem + sequel-number matcher verified by language + cast/director overlap.
 */
export function resolveMovieFranchise(
  anchor: Movie,
  catalog: Movie[]
): FranchiseResolution | null {
  if (!isMovieEntry(anchor)) return null;

  const fIdx = getFranchiseCatalogIndex(catalog);
  const anchorTitle = String(anchor.title || "").trim();
  const anchorOrig = String(anchor.original_title || "").trim();
  const matchBlob = `${anchorTitle} ${anchorOrig} ${anchor.collection_name || ""}`;

  // Check Tier 2 rule match early so multi-collection cinematic universes (e.g., Dark Knight + The Batman + Joker, or LCU)
  // unite across separate TMDB collections instead of stopping at a single 2-film collection!
  let matchedRule: FranchiseRule | undefined;
  for (let r = 0; r < FRANCHISE_RULES.length; r++) {
    const rule = FRANCHISE_RULES[r];
    if (
      rule.pattern.test(matchBlob) &&
      matchesAllowedLang(anchor, rule.allowedLangs) &&
      !(rule.excludePattern && rule.excludePattern.test(matchBlob))
    ) {
      matchedRule = rule;
      break;
    }
  }

  // Tier 1: O(1) TMDB collection_id peers
  const rawColPeers =
    typeof anchor.collection_id === "number" && anchor.collection_id > 0
      ? fIdx.byCollectionId.get(anchor.collection_id) || []
      : [];
  const colPeers = rawColPeers.filter((m) => m.id !== anchor.id);

  // Tier 2: O(1) Curated cinematic universe peers
  const rawRulePeers = matchedRule ? fIdx.byRuleKey.get(matchedRule.key) || [] : [];
  const rulePeers = rawRulePeers.filter((m) => m.id !== anchor.id);

  // If Tier 2 finds a broader cinematic universe (e.g., DC, MCU, LCU, KGF+Salaar, YRF Spy, Maddock), merge Tier 1 + Tier 2!
  if (matchedRule && rulePeers.length > 0) {
    const mergedMap = new Map<number, Movie>();
    for (let i = 0; i < colPeers.length; i++) mergedMap.set(colPeers[i].id, colPeers[i]);
    for (let i = 0; i < rulePeers.length; i++) mergedMap.set(rulePeers[i].id, rulePeers[i]);
    const merged = dedupeAndSortSaga(Array.from(mergedMap.values()), anchor);
    if (merged.length > 0) {
      return {
        franchiseKey: matchedRule.key,
        franchiseLabel: matchedRule.label,
        movies: merged,
        tier: colPeers.length > 0 && rulePeers.length <= colPeers.length ? 1 : 2,
      };
    }
  }

  // Otherwise use Tier 1 TMDB collection directly
  if (colPeers.length > 0) {
    const sorted = dedupeAndSortSaga(colPeers, anchor);
    if (sorted.length > 0) {
      return {
        franchiseKey: `tmdb_col_${anchor.collection_id}`,
        franchiseLabel: anchor.collection_name || "Same Franchise",
        movies: sorted,
        tier: 1,
      };
    }
  }

  // Tier 3: O(1) Algorithmic title-stem + sequel detector (auto-links unmapped Part 1 / Part 2 / sequel pairs)
  const anchorStemInfo = extractTitleStem(anchorTitle);
  if (anchorStemInfo.stem.length >= 4 && !GENERIC_STEMS.has(anchorStemInfo.stem)) {
    const bucket = fIdx.byStem.get(anchorStemInfo.stem);
    if (bucket && bucket.length > 1) {
      const stemPeers: Movie[] = [];
      for (let i = 0; i < bucket.length; i++) {
        const { movie: m, hasSequelCue } = bucket[i];
        if (m.id === anchor.id) continue;
        if (!languagesCompatibleForSequel(anchor, m)) continue;
        if (!anchorStemInfo.hasSequelCue && !hasSequelCue) continue;
        const explicitNumbered =
          /\b(?:[2-9]|ii|iii|iv|part\s*[1-4]|chapter\s*[1-4]|square|returns)\b/i.test(anchorTitle) ||
          /\b(?:[2-9]|ii|iii|iv|part\s*[1-4]|chapter\s*[1-4]|square|returns)\b/i.test(m.title || "");
        if (hasCastOrDirectorOverlap(anchor, m) || explicitNumbered) {
          stemPeers.push(m);
        }
      }

      if (stemPeers.length > 0) {
        const sorted = dedupeAndSortSaga(stemPeers, anchor);
        if (sorted.length > 0) {
          return {
            franchiseKey: `stem_${anchorStemInfo.stem.replace(/\s+/g, "_")}`,
            franchiseLabel: `${toTitleCase(anchorStemInfo.stem)} Series`,
            movies: sorted,
            tier: 3,
          };
        }
      }
    }
  }

  return null;
}
