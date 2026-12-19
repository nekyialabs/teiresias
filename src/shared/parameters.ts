import { arrayLimitFor, stringLimitFor } from "../mcp/input-limits";
import {
  PARAM_INTEGER, PARAM_SAFE_INTEGER, PARAM_MIN, PARAM_BODY_JSON, PARAM_BODY_TOO_LARGE, PARAM_BODY_OBJECT,
  PARAM_TOO_LONG, PARAM_TOO_MANY, PARAM_STRING, PARAM_MUST_BE, PARAM_ONE_OF, PARAM_SCHEMA_TOO_LONG,
  PARAM_SCHEMA_TOO_MANY, PARAM_BELOW_MIN, PARAM_ABOVE_MAX, PARAM_DURATION, PARAM_SAFE_INTEGER_KIND, PARAM_REQUIRED,
  PARAM_UNDECLARED,
} from "../voice/common";

export class ParameterError extends Error {
  constructor(message: string) { super(message); this.name = "ParameterError"; }
}
export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
export function integerParameter(value: string | number | null, name: string, options: { min?: number; fallback?: number; max?: number } = {}): number {
  if (value === null && options.fallback !== undefined) return options.fallback;
  if ((typeof value !== "string" && typeof value !== "number") || (typeof value === "string" && !/^-?\d+$/.test(value))) {
    throw new ParameterError(PARAM_INTEGER(name));
  }
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new ParameterError(PARAM_SAFE_INTEGER(name));
  if (n < (options.min ?? 1)) throw new ParameterError(PARAM_MIN(name, options.min ?? 1));
  return options.max === undefined ? n : Math.min(n, options.max);
}
/** The most characters of JSON body an HTTP write takes: past the largest field the MCP tools allow (a 200,000-character journal entry). */
export const MAX_BODY_CHARS = 1_000_000;

export async function objectBody(request: Request): Promise<Record<string, unknown>> {
  let text: string;
  try { text = await request.text(); } catch { throw new ParameterError(PARAM_BODY_JSON); }
  if (text.length > MAX_BODY_CHARS) throw new ParameterError(PARAM_BODY_TOO_LARGE(MAX_BODY_CHARS.toLocaleString("en-GB")));
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new ParameterError(PARAM_BODY_JSON); }
  if (!isObject(value)) throw new ParameterError(PARAM_BODY_OBJECT);
  // The same ceilings as the tools' schemas (mcp/input-limits.ts), by field name, whatever the endpoint.
  const problem = bodySizeProblem(value, "body");
  if (problem) throw new ParameterError(problem);
  return value;
}

/** Characters the way JSON Schema counts them: a code point once, however many UTF-16 units it takes. */
export function characterCount(s: string): number {
  // A string of N units has at most N code points: only one over the limit by units needs counting.
  return [...s].length;
}

function bodySizeProblem(value: unknown, path: string, key = "", depth = 0): string | null {
  if (typeof value === "string") {
    const max = stringLimitFor(key);
    if (value.length > max && characterCount(value) > max) return PARAM_TOO_LONG(path, max.toLocaleString("en-GB"));
    return null;
  }
  if (depth >= 4) return null;
  if (Array.isArray(value)) {
    const max = arrayLimitFor(key);
    if (value.length > max) return PARAM_TOO_MANY(path, max.toLocaleString("en-GB"));
    for (let i = 0; i < value.length; i++) {
      const problem = bodySizeProblem(value[i], `${path}[${i}]`, key, depth + 1);
      if (problem) return problem;
    }
    return null;
  }
  if (isObject(value)) {
    for (const [name, child] of Object.entries(value)) {
      const problem = bodySizeProblem(child, `${path}.${name}`, name, depth + 1);
      if (problem) return problem;
    }
  }
  return null;
}
export function stringFields(body: Record<string, unknown>, names: string[], required: string[] = [], nullable: string[] = []): void {
  for (const name of names) {
    const value = body[name];
    if (value === undefined && !required.includes(name)) continue;
    if (value === null && nullable.includes(name) && !required.includes(name)) continue;
    if (typeof value !== "string" || (required.includes(name) && !value.trim())) throw new ParameterError(PARAM_STRING(name, required));
  }
}

/** How many to return, where 0 meant "the default" before the native check. */
const COUNT_KEYS = ["limit", "n_results", "n"];

const typesOf = (schema: Record<string, unknown>): unknown[] => Array.isArray(schema.type) ? schema.type : [schema.type];
/**
 * Minds send numbers as strings, and the handlers take them. Before the type
 * check, a canonical numeric string for an integer/number property becomes the
 * number ("5", "-2"; "1.5" for a number; "#12" too for an id), "true"/"false"
 * for a boolean becomes the boolean. Anything else ("1e5", "1garbage", "")
 * stays as it was and the type check refuses it. Returns a copy: what it
 * returns is what the handler receives.
 */
export function coerceToolParameters(schema: Record<string, unknown>, value: unknown): unknown {
  const types = typesOf(schema);
  if (typeof value === "string") {
    const s = value.trim();
    if (!types.includes("string")) {
      if (types.includes("integer") && /^-?\d+$/.test(s) && Number.isSafeInteger(Number(s))) return Number(s);
      if (types.includes("number") && /^-?\d+(\.\d+)?$/.test(s) && Number.isFinite(Number(s))) return Number(s);
      if (types.includes("boolean") && (s === "true" || s === "false")) return s === "true";
    }
    return value;
  }
  if (isObject(value) && isObject(schema.properties)) {
    const out: Record<string, unknown> = { ...value };
    const required = Array.isArray(schema.required) ? schema.required : [];
    for (const [name, child] of Object.entries(schema.properties)) {
      if (!Object.hasOwn(value, name) || !isObject(child)) continue;
      const v = value[name];
      // An optional non-string property given "" is not given: dropped, so the handler's own default
      // applies (weather days "" would otherwise reach `?? 7` as "" and become a zero-day window).
      if (typeof v === "string" && v.trim() === "" && !typesOf(child).includes("string") && !required.includes(name)) { delete out[name]; continue; }
      // An id may carry the "#" the memory shows it with (memory/links.ts endpointOf strips it).
      out[name] = name === "id" && typeof v === "string" && /^#\d+$/.test(v.trim()) && (typesOf(child).includes("integer") || typesOf(child).includes("number"))
        ? coerceToolParameters(child, v.trim().slice(1)) : coerceToolParameters(child, v);
      // An optional count of 0 ("0" too) is not given either: the handler's default, as it was before
      // the positive-integer check refused it (bugs 19; most handlers read `limit || 10`).
      if (out[name] === 0 && COUNT_KEYS.includes(name) && !required.includes(name)) delete out[name];
    }
    return out;
  }
  if (Array.isArray(value) && isObject(schema.items)) return value.map(v => coerceToolParameters(schema.items as Record<string, unknown>, v));
  return value;
}

/** Validate the schema vocabulary used by tool definitions; never echo values. */
export function toolParameterProblem(schema: Record<string, unknown>, value: unknown, path = "arguments", native = false): string | null {
  const type = schema.type;
  const matches = (t: unknown): boolean => t === "object" ? isObject(value) : t === "array" ? Array.isArray(value)
    : t === "number" ? typeof value === "number" && Number.isFinite(value)
    : t === "integer" ? typeof value === "number" && Number.isSafeInteger(value)
    : t === "null" ? value === null : t === "string" || t === "boolean" ? typeof value === t : true;
  if (type !== undefined && !(Array.isArray(type) ? type.some(matches) : matches(type))) return PARAM_MUST_BE(path, String(type));
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return PARAM_ONE_OF(path, schema.enum);
  // Sizes (mcp/input-limits.ts puts them in the schemas). The limit is said, never the value.
  if (typeof value === "string" && typeof schema.maxLength === "number" && value.length > schema.maxLength && characterCount(value) > schema.maxLength) {
    return PARAM_SCHEMA_TOO_LONG(path, schema.maxLength.toLocaleString("en-GB"));
  }
  if (Array.isArray(value) && typeof schema.maxItems === "number" && value.length > schema.maxItems) {
    return PARAM_SCHEMA_TOO_MANY(path, schema.maxItems.toLocaleString("en-GB"));
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) return PARAM_BELOW_MIN(path);
    if (typeof schema.maximum === "number" && value > schema.maximum) return PARAM_ABOVE_MAX(path);
    const key = (path.split('.').at(-1) ?? "").replace(/\[\d+\]$/, "");
    if (native && ["days", "hours"].includes(key) && value <= 0) return PARAM_DURATION(path);
    if (native && (key.endsWith("_id") || key.endsWith("_ids") || ["id", "ids", "from", "to", "landing", "limit", "offset", "n_results", "n"].includes(key)) &&
        (!Number.isSafeInteger(value) || value < (key === "offset" ? 0 : 1))) return PARAM_SAFE_INTEGER_KIND(path, key);
  }
  if (isObject(value) && isObject(schema.properties)) {
    const required = Array.isArray(schema.required) ? schema.required : [];
    for (const name of required) if (typeof name === "string" && !Object.hasOwn(value, name)) return PARAM_REQUIRED(path, name);
    for (const [name, child] of Object.entries(schema.properties)) {
      if (!Object.hasOwn(value, name) || (value[name] === null && !required.includes(name))) continue; // explicit unset/clear stays supported
      if (!isObject(child)) continue;
      // "" for an optional enum/number/boolean is "not given" (tools/organ/grown.ts reads filter:"" so); a free string property keeps its "".
      if (value[name] === "" && !required.includes(name) && (Array.isArray(child.enum) || !typesOf(child).includes("string"))) continue;
      const error = toolParameterProblem(child, value[name], `${path}.${name}`, native);
      if (error) return error;
    }
    if (schema.additionalProperties === false && Object.keys(value).some(k => !Object.hasOwn(schema.properties as object, k))) return PARAM_UNDECLARED(path);
  }
  if (Array.isArray(value) && isObject(schema.items)) {
    for (let i = 0; i < value.length; i++) {
      const error = toolParameterProblem(schema.items, value[i], `${path}[${i}]`, native);
      if (error) return error;
    }
  }
  return null;
}
