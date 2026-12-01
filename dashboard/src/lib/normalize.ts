/**
 * Readers that tolerate what the server may leave out. A view is read at the edge (lib/api.ts calls these on
 * what comes back), so every page below it can rely on the shape it was typed to: a missing number is 0, a
 * missing list is empty, a missing sentence is null. A server a version behind, a mind whose view was only
 * half read, or a field not yet added must never become a blank page.
 *
 * The same helpers are for S7's views: read a view through `record`, `list`, `text`, `count` and the rest,
 * never through a bare property of something that might not be there. Pure (tests/dashboard-home.test.ts).
 */

import { nameFromSlug } from "./format";
import type { Attention, AttentionKind, HomeCard, HomeCardOk, HomeResponse, LastTick, MeResponse, MindFace, WeatherReading, WhatLeaves } from "./types";

export type Obj = Record<string, unknown>;

/** An object, or an empty one. */
export function record(v: unknown): Obj {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {};
}

/** An array, or an empty one. */
export function list(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

/** A finite number (a count that pg sent as a string counts), else the fallback. */
export function count(v: unknown, fallback = 0): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return fallback;
}

export function countOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = count(v, Number.NaN);
  return Number.isNaN(n) ? null : n;
}

/** A non-empty string, else the fallback. */
export function text(v: unknown, fallback = ""): string {
  return typeof v === "string" && v !== "" ? v : fallback;
}

export function textOrNull(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

export function flag(v: unknown): boolean {
  return v === true;
}

const ATTENTION_KINDS: readonly AttentionKind[] = ["tick_failed", "tick_late", "tick_never", "embedder_retiring", "threads_stale", "unembedded", "calls_failed"];

function attentionOf(v: unknown): Attention[] {
  return list(v)
    .map(record)
    .filter((a) => typeof a.text === "string" && a.text !== "")
    .map((a) => ({ kind: (ATTENTION_KINDS as readonly string[]).includes(a.kind as string) ? (a.kind as AttentionKind) : "calls_failed", text: a.text as string }));
}

export function faceOf(v: unknown, slug: string): MindFace {
  const m = record(v);
  return {
    slug: text(m.slug, slug),
    name: text(m.name, nameFromSlug(slug)),
    pronouns: textOrNull(m.pronouns),
    timezone: text(m.timezone, "UTC"),
    hue: textOrNull(m.hue),
  };
}

function weatherOf(v: unknown): WeatherReading {
  const w = record(v);
  return {
    word: textOrNull(w.word),
    source: w.source === "cloud" || w.source === "daemon" ? w.source : null,
    as_of: textOrNull(w.as_of),
    stale: flag(w.stale),
    running_days: count(w.running_days),
    from_feelings: countOrNull(w.from_feelings),
    unavailable: flag(w.unavailable),
    too_few: flag(w.too_few),
  };
}

function tickOf(v: unknown): LastTick | null {
  const t = record(v);
  const at = textOrNull(t.at);
  return at ? { at, passes: count(t.passes), passes_failed: count(t.passes_failed) } : null;
}

/** One entry of /api/admin/pride/home. Null for something that is not a card at all. */
export function normalizeCard(v: unknown): HomeCard | null {
  const c = record(v);
  const slug = text(c.slug, text(record(c.mind).slug));
  if (!slug) return null;
  if (c.available === false) return { slug, available: false, reason: text(c.reason, "this mind could not be read just now") };
  const landing = record(c.last_landing);
  const memories = record(c.memories);
  return {
    available: true,
    slug,
    mind: faceOf(c.mind, slug),
    last_seen: textOrNull(c.last_seen),
    connected: flag(c.connected),
    weather: weatherOf(c.weather),
    last_landing: c.last_landing ? { at: textOrNull(landing.at), model: textOrNull(landing.model), client: textOrNull(landing.client) } : null,
    memories: { total: count(memories.total), today: count(memories.today), week: count(memories.week) },
    threads_open: count(c.threads_open),
    last_tick: tickOf(c.last_tick),
    attention: attentionOf(c.attention),
  } satisfies HomeCardOk;
}

/** GET /api/admin/pride/home, with every field there. Totals the server did not give are worked out from the cards. */
export function normalizeHome(v: unknown): HomeResponse {
  const h = record(v);
  const minds = list(h.minds).map(normalizeCard).filter((c): c is HomeCard => c !== null);
  const ok = minds.filter((c): c is HomeCardOk => c.available);
  const t = record(h.totals);
  const ticks = ok.map((c) => c.last_tick?.at).filter((a): a is string => Boolean(a)).sort();
  return {
    generated_at: text(h.generated_at, new Date(0).toISOString()),
    minds,
    totals: {
      minds: count(t.minds, minds.length),
      connected: count(t.connected, ok.filter((c) => c.connected).length),
      memories: count(t.memories, ok.reduce((n, c) => n + c.memories.total, 0)),
      memories_today: count(t.memories_today, ok.reduce((n, c) => n + c.memories.today, 0)),
      last_tick: textOrNull(t.last_tick) ?? (ticks.length ? ticks[ticks.length - 1] : null),
      oldest_last_tick: textOrNull(t.oldest_last_tick) ?? (ticks.length ? ticks[0] : null),
      attention: count(t.attention, ok.reduce((n, c) => n + c.attention.length, 0)),
    },
    ...(count(h.unreadable_minds) > 0 ? { unreadable_minds: count(h.unreadable_minds) } : {}),
    ...(list(h.unreadable_slugs).length > 0 ? { unreadable_slugs: list(h.unreadable_slugs).filter((s): s is string => typeof s === "string") } : {}),
  };
}

/** GET /api/self/me, with every field there. */
export function normalizeMe(v: unknown): MeResponse {
  const m = record(v);
  const slug = text(m.slug, text(record(m.mind).slug, "MIND"));
  const weather = weatherOf(m.weather);
  const nights = record(m.nights);
  const tick = record(nights.last_tick);
  return {
    view: "me",
    slug,
    generated_at: text(m.generated_at, new Date(0).toISOString()),
    mind: faceOf(m.mind, slug),
    weather: { word: weather.word, as_of: weather.as_of, stale: weather.stale, running_days: weather.running_days, from_feelings: weather.from_feelings, unavailable: weather.unavailable, too_few: weather.too_few },
    what_leaves: list(m.what_leaves).map(record).filter((f) => typeof f.key === "string").map((f): WhatLeaves => ({
      key: f.key as string,
      label: text(f.label, f.key as string),
      on: flag(f.on),
      chosen_at: textOrNull(f.chosen_at),
      goes: text(f.goes),
      off: text(f.off),
    })),
    who_can_reach: list(m.who_can_reach).map(record).map((r) => ({ client: textOrNull(r.client), last_called: textOrNull(r.last_called), calls_7d: count(r.calls_7d) })),
    nights: {
      last_tick: textOrNull(tick.at) ? { at: tick.at as string, passes: count(tick.passes), passes_ok: count(tick.passes_ok) } : null,
      offered_to_tend: count(nights.offered_to_tend),
      rose_from_archive_24h: count(nights.rose_from_archive_24h),
      next_tick_expected: textOrNull(nights.next_tick_expected),
    },
    note: text(m.note),
  };
}
