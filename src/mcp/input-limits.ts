/**
 * How big a tool's input may be.
 *
 * A tool call with a 40 MB `content` or a 30,000-item `observations` was
 * accepted, embedded and stored. Every string and array in a tool's schema
 * gets a ceiling (maxLength, maxItems) here, by what the property is called,
 * and the parameter check (shared/parameters.ts toolParameterProblem) refuses
 * a call that goes past one before anything is written. The ceilings are in
 * the schemas the mind is shown, so it can see them.
 *
 * They are generous: well past anything written by hand, there to stop a
 * runaway or a mistake (a whole file pasted into a name), not to shape
 * writing. A schema that declares its own maxLength or maxItems keeps it.
 * Idempotent, so it can be applied again to a schema already limited.
 */

/** Characters of a string property no one has named below: a few pages. */
export const DEFAULT_MAX_LENGTH = 50_000;
/** Items of an array property no one has named below. */
export const DEFAULT_MAX_ITEMS = 200;

/** A name: of an entity, a place, a person, a relation, a word. */
const NAME_LENGTH = 500;
/** Journal entries and edits: a long telling. */
const TELLING_LENGTH = 200_000;
/** One observation, one fact: a long paragraph or several. */
const OBSERVATION_LENGTH = 20_000;

const STRING_LENGTHS: Record<string, number> = {
  // names
  name: NAME_LENGTH, entity_name: NAME_LENGTH, entity: NAME_LENGTH, from_entity: NAME_LENGTH, to_entity: NAME_LENGTH,
  relation_type: NAME_LENGTH, alias: NAME_LENGTH, happened_at: 100, happened_until: 100, about: NAME_LENGTH, where: NAME_LENGTH, person: NAME_LENGTH, toward: NAME_LENGTH,
  told_by: NAME_LENGTH, tz: NAME_LENGTH, term: NAME_LENGTH, section: NAME_LENGTH, scope: NAME_LENGTH, title: NAME_LENGTH,
  feeling: NAME_LENGTH, emotion: NAME_LENGTH, keyword: NAME_LENGTH, source: NAME_LENGTH, tags: 200, people: NAME_LENGTH,
  // ids said as text
  id: 200, thread_id: 200, tension_id: 200, links: DEFAULT_MAX_LENGTH,
  // tellings and facts
  entry: TELLING_LENGTH, new_content: TELLING_LENGTH, observations: OBSERVATION_LENGTH, note: OBSERVATION_LENGTH,
};

const ARRAY_ITEMS: Record<string, number> = {
  observations: 100, facets: 100, who: 100, felt: 50, links: 100, tags: 50, people: 50, because: 50, changed: 50,
  ids: 200, entities: 200, sources: 100, about: 20, names: 20, about_add: 20, about_remove: 20, about_decline: 20,
};

/** The ceiling on a string called `key` (the name of the property or, for the strings of an array, of the array). */
export function stringLimitFor(key: string): number {
  return key.endsWith("_ids") ? 2000 : key.endsWith("_id") ? 200 : Object.hasOwn(STRING_LENGTHS, key) ? STRING_LENGTHS[key] : DEFAULT_MAX_LENGTH;
}

/** The ceiling on the items of an array called `key`. */
export function arrayLimitFor(key: string): number {
  return key.endsWith("_ids") ? 200 : Object.hasOwn(ARRAY_ITEMS, key) ? ARRAY_ITEMS[key] : DEFAULT_MAX_ITEMS;
}

const typesOf = (schema: Record<string, unknown>): unknown[] => (Array.isArray(schema.type) ? schema.type : [schema.type]);
const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

function walk(schema: Record<string, unknown>, key: string): void {
  const types = typesOf(schema);
  if (types.includes("string") && !Array.isArray(schema.enum) && schema.maxLength === undefined) {
    schema.maxLength = stringLimitFor(key);
  }
  if (types.includes("array")) {
    if (schema.maxItems === undefined) schema.maxItems = arrayLimitFor(key);
    // An item is named for the array it is in: the strings of `observations` are observations.
    if (isObject(schema.items)) walk(schema.items, key);
  }
  if (isObject(schema.properties)) {
    for (const [name, child] of Object.entries(schema.properties)) if (isObject(child)) walk(child, name);
  }
}

/** Put the ceilings in a tool's input schema (in place); returns the tool. */
export function limitInput<T extends { inputSchema: Record<string, unknown> }>(tool: T): T {
  walk(tool.inputSchema, "");
  return tool;
}
