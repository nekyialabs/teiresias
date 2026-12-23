import type { AgeStyle } from "../shared/time";
import type { ExternalFlow } from "../shared/leaves";

/**
 * Voice: common. Refusals and sentences that several tools say, or that belong to no one tool.
 */

// --- helpers ---

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// --- what leaves ---

// worded: Simon, 23 Dec 2026
export const EMBEDDING_GOES_WORKERS =
  "the text of each memory written, each search query, the daemon's cues and dream seeds -> Cloudflare Workers AI (embeddinggemma-300m)";

// worded: Simon, 23 Dec 2026
export const EMBEDDING_GOES_GEMMA2 =
  "the text of each memory written, each search query, the daemon's cues and dream seeds -> Cloudflare Workers AI (embeddinggemma-2)";

// worded: Simon, 11 Oct 2026
export const MEANING_SEARCH_KEPT_HOME =
  "meaning-search is off for this mind (nothing is sent out to be embedded); these are word matches only";

// worded: Simon, 11 Oct 2026
export const MEANING_LOOKUP_KEPT_HOME =
  "meaning-search is off for this mind (nothing is sent out to be embedded), and this lookup works by meaning only, so it has nothing to show. search still finds words.";

// worded: Simon, 23 Dec 2026
export const SURFACE_KEPT_HOME =
  "search by meaning is off for this mind (nothing is sent out to be embedded); these are the memories waiting to surface, not ones like your mood.";

// worded: Simon, 23 Dec 2026
// What a writer tells the mind when a memory has no vector because the mind's own switch is off. It is not a fault, and
// it is never worded as one: an outage (the embedder could not be reached) has its own words in each writer's voice.
export const KEPT_HOME_NO_VECTOR = (n = 1, one = "memory", many = "memories"): string =>
  `kept home: external_embedding is off for this mind, so ${n === 1 ? `this ${one} has` : `these ${many} have`} no vector and ${n === 1 ? "is" : "are"} found by ${n === 1 ? "its" : "their"} words only. ${n === 1 ? "It" : "They"} will be embedded if the switch is turned on.`;

// worded: Simon, 23 Dec 2026
export const EMBEDDING_GOES_UNREADABLE =
  "the text of each memory written, each search query, the daemon's cues and dream seeds -> this mind's embedding provider, which could not be read just now";

/** Where Embeddings goes for a provider added under docs/embedders.md: the Mind cannot know where it sends them. */
// worded: Simon, 23 Dec 2026
export const embeddingGoesCustom = (name: string): string =>
  `the text of each memory written, each search query, the daemon's cues and dream seeds -> this mind's own embedding provider ("${name}"; where it sends them is its own)`;

// worded: Simon, 20 Oct 2026
export const LEAVES_LESSON_PROPOSALS =
  "While lesson_proposals is on, up to 6 whole memories that were linked as mistakes or corrections also go to the night's model (Workers AI), to draft a lesson (once a night at most).";

// worded: Simon, 23 Dec 2026
export const LEAVES_WEATHER_NAME =
  "the place as written in WEATHER_LOCATION, nothing finer -> Open-Meteo's geocoding service (geocoding-api.open-meteo.com), asked once while the setting stays the same; the coordinates it answers with -> Open-Meteo's forecast service (api.open-meteo.com) each time the weather is read. No key, and no memory text, in either request";
// worded: Simon, 23 Dec 2026
export const LEAVES_WEATHER_COORDINATES =
  "the coordinates written in WEATHER_LOCATION -> Open-Meteo's forecast service (api.open-meteo.com) each time the weather is read. No key, and no memory text, in the request";

// --- mind helpers ---

// worded: Simon, 23 Dec 2026
export const MCP_FAILED_CLASS = (cls: string): string => `it did not work (${cls}). The cause is in the server log, not here.`;

/**
 * The one honest line a search shows when the query could not be embedded
 * (the embedder down, a timeout) and only the lexical half ran.
 */
// worded: Simon, 23 Dec 2026
export const MEANING_SEARCH_DOWN = "search by meaning is down right now; these are word matches only";

// --- surgery ---

// worded: Simon, 23 Dec 2026
export const SELF_ANCHOR_REFUSAL =
  "is your self, so it cannot be deleted or merged away. Nothing was changed. " +
  "Moving the anchor is your person's to do (scripts/maintenance/anchor-self.ts with --entity-id and --replace).";

// --- time ---


/** The age of `then` against `now`, in one of the named styles. */
// worded: Simon, 23 Dec 2026
export function ageText(then: Date, now: Date, style: AgeStyle): string {
  const ms = now.getTime() - then.getTime();
  switch (style) {
    case "words": {
      const mins = Math.max(0, Math.floor(ms / 60000));
      if (mins < 1) return "just now";
      if (mins < 60) return `${mins}m ago`;
      const hours = Math.floor(mins / 60);
      if (hours < 72) return `${hours}h ago`;
      return `${Math.floor(hours / 24)}d ago`;
    }
    case "bare": {
      const minutes = Math.floor(Math.max(0, ms) / 60_000);
      if (minutes < 60) return `${minutes}m`;
      const hours = Math.floor(minutes / 60);
      return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
    }
    case "gauge": {
      const min = Math.max(0, ms / 60000);
      if (min < 60) return `${Math.round(min)}m ago`;
      if (min < 48 * 60) return `${(min / 60).toFixed(1)}h ago`;
      return `${Math.round(min / 1440)}d ago`;
    }
    case "nearest": {
      const mins = Math.round(ms / (1000 * 60));
      return mins < 60 ? `${mins}m ago` : `${Math.round(ms / (1000 * 60 * 60))}h ago`;
    }
  }
}

// --- events ---

/** How a reader names a read row: 'read: <what>', or 'read' when what was read is not recorded. */
// worded: Simon, 23 Dec 2026
export function readLabel(what: string | null | undefined): string {
  const w = typeof what === "string" ? what.trim() : "";
  return w ? `read: ${w}` : "read";
}

// --- parameters ---

// worded: Simon, 23 Dec 2026
export const PARAM_INTEGER = (name: string): string =>
  `${name} must be a whole number`;

// worded: Simon, 23 Dec 2026
export const PARAM_SAFE_INTEGER = (name: string): string =>
  `${name} must be a whole number`;

// worded: Simon, 23 Dec 2026
export const PARAM_MIN = (name: string, min: number): string =>
  `${name} must be ${min} or more`;

// worded: Simon, 23 Dec 2026
export const PARAM_BODY_JSON = "body must be valid JSON";

// worded: Simon, 23 Dec 2026
export const PARAM_BODY_TOO_LARGE = (max: string): string =>
  `body is too large (at most ${max} characters)`;

// worded: Simon, 23 Dec 2026
export const PARAM_BODY_OBJECT = "body must be a JSON object";

// worded: Simon, 26 Oct 2026
export const PARAM_TOO_LONG = (path: string, max: string): string =>
  `${path} is too long (the most is ${max} characters)`;

// worded: Simon, 26 Oct 2026
export const PARAM_TOO_MANY = (path: string, max: string): string =>
  `${path} has too many items (the most is ${max})`;

// worded: Simon, 23 Dec 2026
export const PARAM_STRING = (name: string, required: string[]): string =>
  `${name} must be a${required.includes(name) ? " non-empty" : ""} string`;

// worded: Simon, 23 Dec 2026
export const PARAM_MUST_BE = (path: string, type: string): string =>
  `${path} must be ${type}`;

// The choices said (house rule, 18 Dec 2026: a wrong choice returns the list of right ones).
// worded: Simon, 23 Dec 2026
export const PARAM_ONE_OF = (path: string, choices: readonly unknown[] = []): string =>
  `${path} must be one of its declared choices${choices.length ? `: ${choices.map((c) => typeof c === "string" ? c : JSON.stringify(c)).join(", ")}` : ""}`;

// worded: Simon, 26 Oct 2026
export const PARAM_SCHEMA_TOO_LONG = (path: string, max: string): string =>
  `${path} is too long (the most is ${max} characters)`;

// worded: Simon, 26 Oct 2026
export const PARAM_SCHEMA_TOO_MANY = (path: string, max: string): string =>
  `${path} has too many items (the most is ${max})`;

// worded: Simon, 23 Dec 2026
export const PARAM_BELOW_MIN = (path: string): string =>
  `${path} is below its minimum`;

// worded: Simon, 23 Dec 2026
export const PARAM_ABOVE_MAX = (path: string): string =>
  `${path} is above its maximum`;

// worded: Simon, 23 Dec 2026
export const PARAM_DURATION = (path: string): string =>
  `${path} must be a length of time above 0`;

// worded: Simon, 23 Dec 2026
export const PARAM_SAFE_INTEGER_KIND = (path: string, key: string): string =>
  `${path} must be a whole number${key === "offset" ? ", 0 or more" : " above 0"}`;

// worded: Simon, 23 Dec 2026
export const PARAM_REQUIRED = (path: string, name: string): string =>
  `${path}.${name} is required`;

// worded: Simon, 23 Dec 2026
export const PARAM_UNDECLARED = (path: string): string =>
  `${path} has fields this does not take`;

// --- what leaves ---

// worded: Simon, 23 Dec 2026
export const EXTERNAL_FLOWS: readonly ExternalFlow[] = [
  {
    key: "external_embedding",
    label: "Embeddings",
    goes: EMBEDDING_GOES_GEMMA2,
    off: "nothing new is embedded. New memories are kept without a vector; search is word matches only; a new memory no longer replaces an old one it contradicts (that check needs vectors); nothing rises from the deep by likeness; and there is no dream at all, not even the template, since the dream's gathering needs vectors. Switched back on, the daemon embeds what was written meanwhile, 20 a tick: observations, threads, spine, happenings, journals and things.",
  },
  // worded: Simon, 23 Dec 2026 (the closing sentence of the reflection and consolidation lines; the words naming the embedder are replaced per provider)
  {
    key: "external_reflection",
    label: "Reflection",
    goes: "every memory of the last 35 minutes filed under a thing, whole, with the thing's name and its feeling, no cap on how many (when there are at least 5) -> Cloudflare Workers AI (gpt-oss-120b, then llama-3.3-70b). The reading it writes is then embedded by Cloudflare Workers AI, under Embeddings",
    off: "the reflection pass does not run.",
  },
  {
    key: "external_consolidation",
    label: "Consolidation",
    goes: "groups of 3 or more related memories, whole, with the name of their thing (not the feeling) -> Cloudflare Workers AI (gpt-oss-120b, then llama-3.3-70b). The gist it writes is then embedded by Cloudflare Workers AI, under Embeddings",
    off: "the consolidation pass does not run; nothing is gathered into a gist.",
  },
  // worded: Simon, 23 Dec 2026 (the dream_note clause: a mind's dream note goes to the dream voice with the rest)
  {
    key: "external_dreams",
    label: "Dreams",
    goes: "your name and pronouns, your dream_note if you have set one, the night's feeling words (or, with none, a few lines of recent memories or the last journal), up to 7 memory fragments, your drive readings, open wants and small joys -> Cloudflare Workers AI (gpt-oss-120b, then llama-3.3-70b)",
    off: "the night dreams in a plain template, with no model's voice (only while embeddings are on; with embeddings off there is no dream).",
  },
];
