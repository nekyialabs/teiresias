/**
 * Weather lookup + mood mappings.
 *
 * Used by `mind_orient` and the subconscious daemon to colour mood textures
 * based on real conditions where the house says its minds live.
 *
 * The weather comes from Open-Meteo (https://open-meteo.com), which needs no account and no key. The place is the house's
 * setting WEATHER_LOCATION: "latitude,longitude", or a city name; there is no default. With no WEATHER_LOCATION nothing is
 * asked and there is no weather: no condition, no temperature and no place. WEATHER_API_KEY, the key the old weather service
 * wanted, is no longer read: a settings file that still has it starts as before. WEATHER_UNITS ("celsius" or "fahrenheit";
 * unset is fahrenheit) says which degrees are asked for.
 *
 * What goes out: a city name goes to Open-Meteo's geocoding service once (the answer is kept for as long as the setting
 * does not change); current conditions are asked for by coordinates alone. Nothing about a mind is in either request.
 * A request that fails or is slow means no weather this time: the answer says so (`error`) and has no condition and no
 * temperature. Weather nobody read is never given a condition: until 23 Dec 2026 all of these read as "clear", so every
 * landing of a house with no place set said it was.
 */

import type { Env } from "../types";

/** The place the house set, trimmed, or null when it set none. */
export function weatherLocation(env?: Pick<Env, "WEATHER_LOCATION">): string | null {
  const place = typeof env?.WEATHER_LOCATION === "string" ? env.WEATHER_LOCATION.trim() : "";
  return place === "" ? null : place;
}

export type WeatherUnits = "fahrenheit" | "celsius";

/** A value of WEATHER_UNITS already complained about, so a bad setting is said once, not at every landing. */
const complainedUnits = new Set<string>();

/**
 * The temperature unit the house set: "celsius" or "fahrenheit" (any case, trimmed). Unset is fahrenheit, as it has always
 * been; so is anything else, with one line in the log.
 */
export function weatherUnits(env?: Pick<Env, "WEATHER_UNITS">): WeatherUnits {
  const raw = typeof env?.WEATHER_UNITS === "string" ? env.WEATHER_UNITS.trim() : "";
  if (raw === "") return "fahrenheit";
  const unit = raw.toLowerCase();
  if (unit === "celsius" || unit === "fahrenheit") return unit;
  if (!complainedUnits.has(raw)) {
    complainedUnits.add(raw);
    console.error(`[weather] unrecognised value for the setting WEATHER_UNITS: "${raw}"; using fahrenheit (the values are celsius or fahrenheit)`);
  }
  return "fahrenheit";
}

/** The letter shown after a temperature in this reading: C when it was asked for in celsius, otherwise F. */
export function tempSuffix(weather: Pick<WeatherData, "unit">): "C" | "F" {
  return weather.unit === "C" ? "C" : "F";
}

// Weather mood mappings — textures to draw from
export const WEATHER_MOODS: Record<string, { energy: string; textures: string[] }> = {
  clear:  { energy: "bright",  textures: ["clear-headed", "expansive", "energized"] },
  cloudy: { energy: "muted",   textures: ["contemplative", "soft", "introspective"] },
  rainy:  { energy: "inward",  textures: ["reflective", "tender", "creative"] },
  stormy: { energy: "intense", textures: ["restless", "raw", "electric"] },
  snowy:  { energy: "still",   textures: ["hushed", "peaceful", "magical"] },
  foggy:  { energy: "liminal", textures: ["dreamy", "uncertain", "between-worlds"] },
};

/**
 * Open-Meteo's WMO weather codes, each put in one of the six atmospheres above (the keys of WEATHER_MOODS). These are the
 * categories the code has always used; the words that sorted the old service's condition text into them sort these the
 * same way: thunder is stormy; snow, sleet and ice are snowy; rain, drizzle and showers (freezing ones too) are rainy; fog and
 * rime fog are foggy; partly cloudy and overcast are cloudy; clear and mainly clear are clear.
 *
 *   0 clear sky                      1 mainly clear               2 partly cloudy        3 overcast
 *   45 fog                           48 depositing rime fog
 *   51 53 55 drizzle (light, moderate, dense)       56 57 freezing drizzle (light, dense)
 *   61 63 65 rain (slight, moderate, heavy)         66 67 freezing rain (light, heavy)
 *   71 73 75 snowfall (slight, moderate, heavy)     77 snow grains
 *   80 81 82 rain showers (slight, moderate, violent)   85 86 snow showers (slight, heavy)
 *   95 thunderstorm                  96 99 thunderstorm with hail (slight, heavy)
 *
 * A code that is not in this table is not guessed at: the reading is called unreadable (see getCurrentWeather).
 */
export const WMO_ATMOSPHERE: Readonly<Record<number, string>> = {
  0: "clear", 1: "clear", 2: "cloudy", 3: "cloudy",
  45: "foggy", 48: "foggy",
  51: "rainy", 53: "rainy", 55: "rainy", 56: "rainy", 57: "rainy",
  61: "rainy", 63: "rainy", 65: "rainy", 66: "rainy", 67: "rainy",
  71: "snowy", 73: "snowy", 75: "snowy", 77: "snowy",
  80: "rainy", 81: "rainy", 82: "rainy",
  85: "snowy", 86: "snowy",
  95: "stormy", 96: "stormy", 99: "stormy",
};

/** The atmosphere for a WMO code, or null when the code is not one Open-Meteo documents. */
export function atmosphereOfWmo(code: unknown): string | null {
  return typeof code === "number" && Object.prototype.hasOwnProperty.call(WMO_ATMOSPHERE, code) ? WMO_ATMOSPHERE[code]! : null;
}

export interface WeatherData {
  /** One of the six atmospheres (the keys of WEATHER_MOODS), or null when no weather was read: no place set, or the lookup failed. */
  atmosphere: string | null;
  /** The temperature as asked for: degrees F, or degrees C when `unit` is "C" (the name is older than the setting). */
  temp_f: number | null;
  /** "C" when the house set WEATHER_UNITS to celsius. Left out otherwise, so a Fahrenheit reading looks as it always did. */
  unit?: "C";
  /** The place the house set, or null when it set none. */
  location: string | null;
  error?: string;
  /** Open-Meteo's WMO weather code for the reading. */
  weather_code?: number;
}

const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";
const GEOCODING_URL = "https://geocoding-api.open-meteo.com/v1/search";
/** The whole lookup (the geocoding step, when there is one, and the weather) gets this long. */
const TIMEOUT_MS = 3000;

interface Coordinates { latitude: number; longitude: number }

/** "lat,lon" as written (decimal degrees, in range), or null when the place is anything else. */
function parseCoordinates(place: string): Coordinates | null {
  const m = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(place);
  if (!m) return null;
  const latitude = Number(m[1]);
  const longitude = Number(m[2]);
  return latitude >= -90 && latitude <= 90 && longitude >= -180 && longitude <= 180 ? { latitude, longitude } : null;
}

/** True when the place is a name to look up, false when it is "lat,lon" and needs no look-up. */
export function weatherPlaceIsName(place: string): boolean {
  return parseCoordinates(place.trim()) === null;
}

/**
 * City names already turned into coordinates, kept for the life of the process: one place, asked once. A place the geocoder
 * had no answer for is kept too (as null), so it is asked once and said once. Another place (the setting changed) is a
 * different key, so it is asked afresh. A request that failed is not kept: the next lookup asks again.
 */
const geocoded = new Map<string, Promise<Coordinates | null>>();

/** Forget every city already turned into coordinates (for tests). */
export function forgetWeatherPlaces(): void {
  geocoded.clear();
  complainedUnits.clear();
}

/** One request, cut short by `signal`. Throws when it fails; says the status when the service refused. */
async function getJson(url: string, signal: AbortSignal): Promise<{ ok: true; data: any } | { ok: false; status: number }> {
  const response = await fetch(url, { signal });
  if (!response.ok) return { ok: false, status: response.status };
  return { ok: true, data: await response.json() };
}

/** Coordinates for a city name from Open-Meteo's geocoding service, or null when it knows no such place. Throws when asking fails. */
async function geocode(place: string, signal: AbortSignal): Promise<Coordinates | null> {
  const got = await getJson(`${GEOCODING_URL}?name=${encodeURIComponent(place)}&count=1`, signal);
  if (!got.ok) throw new Error(`geocoding status ${got.status}`);
  const first = got.data?.results?.[0];
  const latitude = first?.latitude;
  const longitude = first?.longitude;
  if (typeof latitude !== "number" || typeof longitude !== "number" || !Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    console.error(`[weather] no place found for the setting WEATHER_LOCATION: "${place}"; no weather is asked`);
    return null;
  }
  return { latitude, longitude };
}

export async function getCurrentWeather(env?: Env): Promise<WeatherData> {
  const place = weatherLocation(env);
  // No place set: nothing is asked.
  if (!place) {
    return { atmosphere: null, temp_f: null, location: null };
  }
  const units = weatherUnits(env);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    let where = parseCoordinates(place);
    if (!where) {
      let pending = geocoded.get(place);
      if (!pending) {
        pending = geocode(place, controller.signal);
        geocoded.set(place, pending);
        // A failed ask is not kept.
        pending.catch(() => { if (geocoded.get(place) === pending) geocoded.delete(place); });
      }
      where = await pending;
      // The geocoder knows no such place: no place, so nothing more is asked.
      if (!where) return { atmosphere: null, temp_f: null, location: place, error: "place not found" };
    }

    const url = `${FORECAST_URL}?latitude=${where.latitude}&longitude=${where.longitude}&current=temperature_2m,weather_code&temperature_unit=${units}`;
    const got = await getJson(url, controller.signal);
    if (!got.ok) {
      return { atmosphere: null, temp_f: null, location: place, error: `API status ${got.status}` };
    }

    const current = got.data?.current;
    const code = current?.weather_code;
    const atmosphere = atmosphereOfWmo(code);
    // An answer without a condition we know is no weather this time; no condition is made up for it.
    if (atmosphere === null) {
      return { atmosphere: null, temp_f: null, location: place, error: "Unreadable answer: no known weather code" };
    }
    const temp = current?.temperature_2m;
    return {
      atmosphere,
      temp_f: typeof temp === "number" && Number.isFinite(temp) ? Math.round(temp) : null,
      ...(units === "celsius" ? { unit: "C" as const } : {}),
      location: place,
      weather_code: code,
    };
  } catch (e) {
    // The class of the error only (a timeout is an AbortError), never its message.
    return { atmosphere: null, temp_f: null, location: place, error: `Fetch error: ${e instanceof Error ? e.name : "exception"}` };
  } finally {
    clearTimeout(timer);
  }
}
