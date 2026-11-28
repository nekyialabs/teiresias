-- Teiresias baseline schema.
--
-- This is the whole database as it stands at release: tables first, in the order
-- their foreign keys allow, grouped by area; then the rules that run inside the
-- database (functions and triggers); then the rows a fresh database starts with.
-- Every later change is a numbered file after this one (see migrations/README.md).

-- ============================================================================
-- Extensions
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS vector;

-- ============================================================================
-- Entities
-- Who and what a mind can have memories about. entities is the one list;
-- people and nodes mirror it (see "Entity routing" below).
-- ============================================================================

-- People, peers, places, projects, ideas: everything a memory can be about.
CREATE TABLE entities (
  id              serial,
  name            text NOT NULL,
  entity_type     text NOT NULL,
  primary_context text DEFAULT 'default',
  salience        text DEFAULT 'active',
  created_at      timestamp with time zone DEFAULT now(),
  updated_at      timestamp with time zone DEFAULT now(),
  affect_valence  double precision,
  affect_arousal  double precision,
  affect_n        integer,
  archived_by     text,
  closed_at       timestamp with time zone,
  closed_reason   text,
  CONSTRAINT entities_pkey PRIMARY KEY (id),
  CONSTRAINT entities_name_key UNIQUE (name),
  CONSTRAINT entities_closed_check CHECK (((closed_at IS NULL) AND (closed_reason IS NULL)) OR ((closed_at IS NOT NULL) AND (closed_reason IS NOT NULL) AND ((char_length(btrim(closed_reason)) >= 1) AND (char_length(btrim(closed_reason)) <= 200)))),
  CONSTRAINT entities_entity_type_check CHECK (entity_type IN ('concept', 'project', 'infrastructure', 'artifact', 'moment', 'session_log', 'practice', 'research', 'journal', 'community', 'emotional_pattern', 'relationship', 'self', 'place', 'object', 'peer_ai', 'person'))
);
CREATE INDEX idx_entities_lower_name ON entities USING btree (lower(name));
CREATE INDEX idx_entities_name ON entities USING btree (name);
CREATE INDEX idx_entities_salience ON entities USING btree (salience);
CREATE INDEX idx_entities_squashed_name ON entities USING btree (lower(regexp_replace(name, '[[:space:]]+'::text, ''::text, 'g'::text)));
CREATE INDEX idx_entities_type ON entities USING btree (entity_type);

-- The entities that are people (self, person, peer_ai), mirrored from entities
-- by trigger.
CREATE TABLE people (
  id              integer NOT NULL,
  name            text NOT NULL,
  kind            text NOT NULL,
  salience        text DEFAULT 'active',
  primary_context text DEFAULT 'default',
  created_at      timestamp with time zone DEFAULT now(),
  updated_at      timestamp with time zone DEFAULT now(),
  CONSTRAINT people_pkey PRIMARY KEY (id),
  CONSTRAINT people_kind_check CHECK (kind IN ('self', 'person', 'peer_ai'))
);
CREATE INDEX people_kind_idx ON people USING btree (kind);
CREATE INDEX people_name_idx ON people USING btree (name);
CREATE INDEX people_salience_idx ON people USING btree (salience);

-- The entities that are not people (concepts, projects, places, ...), mirrored
-- from entities by trigger.
CREATE TABLE nodes (
  id              integer NOT NULL,
  name            text NOT NULL,
  kind            text NOT NULL,
  salience        text DEFAULT 'active',
  primary_context text DEFAULT 'default',
  created_at      timestamp with time zone DEFAULT now(),
  updated_at      timestamp with time zone DEFAULT now(),
  CONSTRAINT nodes_pkey PRIMARY KEY (id),
  CONSTRAINT nodes_kind_check CHECK (kind IN ('concept', 'project', 'infrastructure', 'artifact', 'moment', 'session_log', 'practice', 'research', 'journal', 'community', 'emotional_pattern', 'relationship', 'self', 'place', 'object'))
);
CREATE INDEX nodes_kind_idx ON nodes USING btree (kind);
CREATE INDEX nodes_name_idx ON nodes USING btree (name);
CREATE INDEX nodes_salience_idx ON nodes USING btree (salience);

-- Other names an entity is known by.
CREATE TABLE entity_aliases (
  name      text NOT NULL,
  entity_id integer NOT NULL,
  made_by   text NOT NULL,
  made_at   timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT entity_aliases_pkey PRIMARY KEY (name),
  CONSTRAINT entity_aliases_entity_fk FOREIGN KEY (entity_id) REFERENCES entities(id) ON DELETE CASCADE,
  CONSTRAINT entity_aliases_made_by_check CHECK (made_by ~ '^[a-z][a-z0-9_.:-]{0,79}$'),
  CONSTRAINT entity_aliases_name_check CHECK (btrim(name) <> '')
);
CREATE INDEX idx_entity_aliases_entity ON entity_aliases USING btree (entity_id);

-- ============================================================================
-- Landings and events
-- Arrivals (a landing is one orient) and the episodes that happened.
-- ============================================================================

-- What a mind said of itself when it landed.
CREATE TABLE self_reads (
  id                serial,
  content           text NOT NULL,
  read_valence      real,
  read_arousal      real,
  snapshot_dominant text,
  snapshot_valence  real,
  snapshot_arousal  real,
  snapshot_as_of    timestamp with time zone,
  created_at        timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT self_reads_pkey PRIMARY KEY (id)
);
CREATE INDEX idx_self_reads_created ON self_reads USING btree (created_at DESC);

-- One row per arrival; rows written during it point back at it.
CREATE TABLE landings (
  id           bigserial,
  landed_at    timestamp with time zone DEFAULT now() NOT NULL,
  model        text,
  surface      text DEFAULT 'mcp' NOT NULL,
  self_read_id integer,
  CONSTRAINT landings_pkey PRIMARY KEY (id),
  CONSTRAINT landings_self_read_id_fkey FOREIGN KEY (self_read_id) REFERENCES self_reads(id) ON DELETE SET NULL
);
CREATE INDEX idx_landings_landed_at ON landings USING btree (landed_at DESC);

-- The one question a day that orient asks about a mind's own record.
CREATE TABLE landing_questions (
  id            bigserial,
  asked_on      date NOT NULL,
  asked_at      timestamp with time zone DEFAULT now() NOT NULL,
  kind          text NOT NULL,
  a_table       text NOT NULL,
  a_id          text NOT NULL,
  b_table       text,
  b_id          text,
  landing_id    bigint,
  choice        text,
  answer        text,
  answered_at   timestamp with time zone,
  retrospective boolean DEFAULT true NOT NULL,
  written_by    text,
  CONSTRAINT landing_questions_pkey PRIMARY KEY (id),
  CONSTRAINT landing_questions_landing_id_fkey FOREIGN KEY (landing_id) REFERENCES landings(id) ON DELETE SET NULL,
  CONSTRAINT landing_questions_answer_check CHECK ((answer IS NULL) OR ((char_length(btrim(answer)) >= 1) AND (char_length(btrim(answer)) <= 2000))),
  CONSTRAINT landing_questions_answered_check CHECK (((choice IS NULL) = (answered_at IS NULL)) AND ((choice IS NULL) = (written_by IS NULL)) AND ((choice IS NOT NULL) OR (answer IS NULL)) AND ((choice IS DISTINCT FROM 'answered') OR (answer IS NOT NULL))),
  CONSTRAINT landing_questions_choice_check CHECK ((choice IS NULL) OR (choice IN ('answered', 'dont_know', 'nothing_changed', 'not_now'))),
  CONSTRAINT landing_questions_id_check CHECK ((a_id ~ '^[0-9]{1,19}$') AND ((b_id IS NULL) OR (b_id ~ '^[0-9]{1,19}$'))),
  CONSTRAINT landing_questions_kind_check CHECK (kind IN ('audit_gap', 'unexplained_change', 'due_prediction', 'restates', 'ambiguous_link', 'unsourced_lesson')),
  CONSTRAINT landing_questions_pair_check CHECK (((b_table IS NULL) = (b_id IS NULL)) AND (NOT ((a_table = b_table) AND (a_id = b_id)))),
  CONSTRAINT landing_questions_table_check CHECK ((a_table IN ('identity', 'compass', 'compass_history', 'self_changes', 'predictions', 'observations', 'memory_links')) AND ((b_table IS NULL) OR (b_table IN ('identity', 'compass', 'compass_history', 'self_changes', 'predictions', 'observations', 'memory_links')))),
  CONSTRAINT landing_questions_written_by_check CHECK ((written_by IS NULL) OR (written_by = 'self') OR (written_by ~ '^self:[a-z][a-z0-9_]{0,31}$'))
);
CREATE UNIQUE INDEX landing_questions_asked_on_key ON landing_questions USING btree (asked_on);
CREATE UNIQUE INDEX landing_questions_final_key ON landing_questions USING btree (kind, a_table, a_id, COALESCE(b_table, ''::text), COALESCE(b_id, ''::text)) WHERE (choice = ANY (ARRAY['dont_know'::text, 'nothing_changed'::text]));

-- What a landing has told a mind once, so the next landing does not repeat it.
CREATE TABLE told_once (
  key        text NOT NULL,
  since      timestamp with time zone,
  told_at    timestamp with time zone DEFAULT now() NOT NULL,
  landing_id bigint,
  CONSTRAINT told_once_pkey PRIMARY KEY (key),
  CONSTRAINT told_once_landing_id_fkey FOREIGN KEY (landing_id) REFERENCES landings(id) ON DELETE SET NULL,
  CONSTRAINT told_once_key_check CHECK (key ~ '^[a-z][a-z0-9_]{0,63}$')
);

-- Episodes: what happened, when, where and with whom.
CREATE TABLE events (
  id                 bigserial,
  title              text NOT NULL,
  kind               text DEFAULT 'happening' NOT NULL,
  gist               text,
  happened_at        timestamp with time zone,
  happened_until     timestamp with time zone,
  happened_precision text DEFAULT 'minute' NOT NULL,
  tz                 text,
  place_entity_id    integer,
  place_note         text,
  parent_event_id    bigint,
  weight             text DEFAULT 'medium' NOT NULL,
  known_as           text NOT NULL,
  told_by_entity_id  integer,
  told_by_note       text,
  channel            text,
  written_by         text NOT NULL,
  landing_id         bigint,
  recorded_at        timestamp with time zone DEFAULT now() NOT NULL,
  archived_at        timestamp with time zone,
  legacy_entity_id   integer,
  CONSTRAINT events_pkey PRIMARY KEY (id),
  CONSTRAINT events_legacy_entity_id_key UNIQUE (legacy_entity_id),
  CONSTRAINT events_landing_id_fkey FOREIGN KEY (landing_id) REFERENCES landings(id) ON DELETE SET NULL,
  CONSTRAINT events_legacy_entity_id_fkey FOREIGN KEY (legacy_entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT events_parent_event_id_fkey FOREIGN KEY (parent_event_id) REFERENCES events(id) ON DELETE SET NULL,
  CONSTRAINT events_place_entity_id_fkey FOREIGN KEY (place_entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT events_told_by_entity_id_fkey FOREIGN KEY (told_by_entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT events_channel_check CHECK (channel IN ('conversation', 'photo', 'voice', 'text', 'tool', 'sensor', 'archive')),
  CONSTRAINT events_check CHECK ((happened_until IS NULL) OR (happened_at IS NULL) OR (happened_until >= happened_at)),
  CONSTRAINT events_happened_precision_check CHECK (happened_precision IN ('minute', 'hour', 'day', 'month', 'year', 'era')),
  CONSTRAINT events_kind_check CHECK (kind IN ('happening', 'conversation', 'session', 'reading', 'making', 'milestone', 'gathered')),
  CONSTRAINT events_known_as_check CHECK (known_as IN ('lived', 'told', 'read', 'inferred', 'unknown')),
  CONSTRAINT events_weight_check CHECK (weight IN ('light', 'medium', 'heavy')),
  CONSTRAINT events_written_by_check CHECK (written_by NOT LIKE 'daemon:%')
);
CREATE INDEX idx_events_happened_at ON events USING btree (happened_at DESC);
CREATE INDEX idx_events_place ON events USING btree (place_entity_id) WHERE (place_entity_id IS NOT NULL);
CREATE INDEX idx_events_recorded_at ON events USING btree (recorded_at DESC);

-- Who took part in an event, and in what role.
CREATE TABLE event_participants (
  event_id  bigint NOT NULL,
  entity_id integer NOT NULL,
  role      text NOT NULL,
  presence  text,
  CONSTRAINT event_participants_pkey PRIMARY KEY (event_id, entity_id, role),
  CONSTRAINT event_participants_entity_id_fkey FOREIGN KEY (entity_id) REFERENCES entities(id) ON DELETE CASCADE,
  CONSTRAINT event_participants_event_id_fkey FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE CASCADE,
  CONSTRAINT event_participants_presence_check CHECK (presence IN ('in_person', 'remote', 'via_photo', 'via_voice', 'via_text')),
  CONSTRAINT event_participants_role_check CHECK (role IN ('self', 'with', 'present', 'spoken_of'))
);
CREATE INDEX idx_event_participants_entity ON event_participants USING btree (entity_id);

-- Links between events (follows, causes, ...).
CREATE TABLE event_links (
  from_event_id bigint NOT NULL,
  to_event_id   bigint NOT NULL,
  link          text NOT NULL,
  created_at    timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT event_links_pkey PRIMARY KEY (from_event_id, to_event_id, link),
  CONSTRAINT event_links_from_event_id_fkey FOREIGN KEY (from_event_id) REFERENCES events(id) ON DELETE CASCADE,
  CONSTRAINT event_links_to_event_id_fkey FOREIGN KEY (to_event_id) REFERENCES events(id) ON DELETE CASCADE,
  CONSTRAINT event_links_check CHECK (from_event_id <> to_event_id),
  CONSTRAINT event_links_link_check CHECK (link IN ('led_to', 'about', 'recalls', 'same_as'))
);
CREATE INDEX idx_event_links_to ON event_links USING btree (to_event_id);

-- ============================================================================
-- Memories
-- The things a mind keeps, and how each is embedded.
-- ============================================================================

-- The core memory: one fact, feeling or observation about an entity.
CREATE TABLE observations (
  id                    serial,
  entity_id             integer NOT NULL,
  content               text NOT NULL,
  salience              text DEFAULT 'active',
  emotion               text,
  added_at              timestamp with time zone DEFAULT now(),
  weight                text DEFAULT 'medium',
  updated_at            timestamp with time zone,
  charge                text DEFAULT 'fresh',
  sit_count             integer DEFAULT 0,
  last_sat_at           timestamp with time zone,
  resolution_note       text,
  resolved_at           timestamp with time zone,
  linked_observation_id integer,
  last_surfaced_at      timestamp with time zone,
  surface_count         integer DEFAULT 0,
  novelty_score         double precision DEFAULT 1.0,
  certainty             text DEFAULT 'believed',
  source                text DEFAULT 'conversation',
  archived_at           timestamp with time zone,
  source_date           date,
  context               text DEFAULT 'default',
  access_count          integer DEFAULT 0,
  last_accessed_at      timestamp with time zone,
  valid_from            timestamp with time zone,
  valid_until           timestamp with time zone,
  superseded_by         integer,
  supersedes            integer,
  person_id             integer,
  node_id               integer,
  rescued_at            timestamp with time zone,
  known_as              text,
  written_by            text,
  told_by_entity_id     integer,
  told_by_note          text,
  channel               text,
  happened_at           timestamp with time zone,
  happened_until        timestamp with time zone,
  happened_precision    text,
  landing_id            bigint,
  provenance_basis      text,
  event_id              bigint,
  kept_at               timestamp with time zone,
  kept_reason           text,
  touched_at            timestamp with time zone,
  linked_at             timestamp with time zone,
  CONSTRAINT observations_pkey PRIMARY KEY (id),
  CONSTRAINT observations_entity_id_fkey FOREIGN KEY (entity_id) REFERENCES entities(id) ON DELETE CASCADE,
  CONSTRAINT observations_event_fk FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL,
  CONSTRAINT observations_landing_fk FOREIGN KEY (landing_id) REFERENCES landings(id) ON DELETE SET NULL,
  CONSTRAINT observations_linked_observation_id_fkey FOREIGN KEY (linked_observation_id) REFERENCES observations(id),
  CONSTRAINT observations_superseded_by_fkey FOREIGN KEY (superseded_by) REFERENCES observations(id),
  CONSTRAINT observations_supersedes_fkey FOREIGN KEY (supersedes) REFERENCES observations(id),
  CONSTRAINT observations_told_by_entity_fk FOREIGN KEY (told_by_entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT observations_certainty_check CHECK (certainty IN ('believed', 'known', 'tentative')),
  CONSTRAINT observations_channel_check CHECK (channel IN ('conversation', 'photo', 'voice', 'text', 'tool', 'sensor', 'archive')),
  CONSTRAINT observations_charge_check CHECK (charge IN ('fresh', 'active', 'processing', 'metabolized')),
  CONSTRAINT observations_consolidated_is_derived_check CHECK ((source IS DISTINCT FROM 'consolidated') OR (known_as = 'derived')),
  CONSTRAINT observations_context_check CHECK ((context IS NULL) OR (context IN ('default', 'emotional-processing', 'interests-curiosities', 'creative-space', 'relational-models', 'episodic', 'values-ethics', 'research'))),
  CONSTRAINT observations_daemon_is_derived_check CHECK ((written_by IS NULL) OR (written_by NOT LIKE 'daemon:%') OR (NOT (known_as IS DISTINCT FROM 'derived'))),
  CONSTRAINT observations_happened_precision_check CHECK (happened_precision IN ('minute', 'hour', 'day', 'month', 'year', 'era')),
  CONSTRAINT observations_kept_check CHECK (((kept_at IS NULL) AND (kept_reason IS NULL)) OR ((kept_at IS NOT NULL) AND (kept_reason IS NOT NULL) AND ((char_length(btrim(kept_reason)) >= 1) AND (char_length(btrim(kept_reason)) <= 200)))),
  CONSTRAINT observations_known_as_check CHECK (known_as IN ('lived', 'told', 'read', 'inferred', 'derived', 'unknown')),
  CONSTRAINT observations_salience_check CHECK (salience IN ('active', 'high', 'background', 'foundational', 'medium', 'heavy')),
  CONSTRAINT observations_source_check CHECK (source IN ('conversation', 'realization', 'external', 'consolidated', 'inferred', 'journal')),
  CONSTRAINT observations_subject_check CHECK ((person_id IS NULL) <> (node_id IS NULL)),
  CONSTRAINT observations_told_has_teller_check CHECK ((known_as IS DISTINCT FROM 'told') OR (told_by_entity_id IS NOT NULL) OR (told_by_note IS NOT NULL) OR (provenance_basis IS NOT NULL)),
  CONSTRAINT observations_weight_check CHECK (weight IN ('light', 'medium', 'heavy'))
);
CREATE INDEX idx_observations_access ON observations USING btree (access_count);
CREATE INDEX idx_observations_added_at ON observations USING btree (added_at);
CREATE INDEX idx_observations_archived ON observations USING btree (archived_at);
CREATE INDEX idx_observations_certainty ON observations USING btree (certainty);
CREATE INDEX idx_observations_charge ON observations USING btree (charge);
CREATE INDEX idx_observations_context ON observations USING btree (context);
CREATE INDEX idx_observations_entity ON observations USING btree (entity_id);
CREATE INDEX idx_observations_event_id ON observations USING btree (event_id) WHERE (event_id IS NOT NULL);
CREATE INDEX idx_observations_last_accessed ON observations USING btree (last_accessed_at);
CREATE INDEX idx_observations_last_surfaced ON observations USING btree (last_surfaced_at);
CREATE INDEX idx_observations_novelty ON observations USING btree (novelty_score);
CREATE INDEX idx_observations_pending_rescue ON observations USING btree (rescued_at) WHERE ((rescued_at IS NOT NULL) AND (last_surfaced_at IS NULL));
CREATE INDEX idx_observations_source ON observations USING btree (source);
CREATE INDEX idx_observations_source_date ON observations USING btree (source_date);
CREATE INDEX idx_observations_superseded ON observations USING btree (superseded_by);
CREATE INDEX idx_observations_surface_count ON observations USING btree (surface_count);
CREATE INDEX idx_observations_valid_until ON observations USING btree (valid_until);
CREATE INDEX idx_observations_weight ON observations USING btree (weight);
CREATE INDEX idx_observations_weight_charge ON observations USING btree (weight, charge);

-- Earlier wordings of an observation.
CREATE TABLE observation_versions (
  id             serial,
  observation_id integer NOT NULL,
  version_num    integer NOT NULL,
  content        text NOT NULL,
  weight         text,
  emotion        text,
  edited_at      timestamp with time zone DEFAULT now(),
  CONSTRAINT observation_versions_pkey PRIMARY KEY (id),
  CONSTRAINT observation_versions_observation_id_fkey FOREIGN KEY (observation_id) REFERENCES observations(id) ON DELETE CASCADE
);
CREATE INDEX idx_observation_versions_num ON observation_versions USING btree (observation_id, version_num DESC);
CREATE INDEX idx_observation_versions_obs ON observation_versions USING btree (observation_id);

-- Times a mind sat with an observation.
CREATE TABLE observation_sits (
  id             serial,
  observation_id integer NOT NULL,
  sit_note       text,
  sat_at         timestamp with time zone DEFAULT now(),
  CONSTRAINT observation_sits_pkey PRIMARY KEY (id),
  CONSTRAINT observation_sits_observation_id_fkey FOREIGN KEY (observation_id) REFERENCES observations(id) ON DELETE CASCADE
);
CREATE INDEX idx_observation_sits_obs ON observation_sits USING btree (observation_id);

-- Observations that never surface, marked for rescue.
CREATE TABLE orphan_observations (
  id                  serial,
  observation_id      integer NOT NULL,
  first_marked        timestamp with time zone DEFAULT now(),
  rescue_attempts     integer DEFAULT 0,
  last_rescue_attempt timestamp with time zone,
  CONSTRAINT orphan_observations_pkey PRIMARY KEY (id),
  CONSTRAINT orphan_observations_observation_id_key UNIQUE (observation_id),
  CONSTRAINT orphan_observations_observation_id_fkey FOREIGN KEY (observation_id) REFERENCES observations(id) ON DELETE CASCADE
);
CREATE INDEX idx_orphan_observations_obs ON orphan_observations USING btree (observation_id);

-- Older notes, superseded by observations but still readable.
CREATE TABLE notes (
  id                serial,
  content           text NOT NULL,
  weight            text DEFAULT 'medium',
  context           text DEFAULT 'default',
  emotion           text,
  created_at        timestamp with time zone DEFAULT now(),
  charge            text DEFAULT 'fresh',
  sit_count         integer DEFAULT 0,
  last_sat_at       timestamp with time zone,
  resolution_note   text,
  resolved_at       timestamp with time zone,
  linked_insight_id integer,
  CONSTRAINT notes_pkey PRIMARY KEY (id),
  CONSTRAINT notes_linked_insight_id_fkey FOREIGN KEY (linked_insight_id) REFERENCES notes(id)
);
CREATE INDEX idx_notes_charge ON notes USING btree (charge);
CREATE INDEX idx_notes_context ON notes USING btree (context);
CREATE INDEX idx_notes_weight_charge ON notes USING btree (weight, charge);

-- Journal entries: episodic memory in a mind's own voice.
CREATE TABLE journals (
  id                 serial,
  entry_date         text,
  content            text NOT NULL,
  tags               text DEFAULT '[]',
  emotion            text,
  created_at         timestamp with time zone DEFAULT now(),
  journal_type       text DEFAULT 'entry',
  known_as           text,
  written_by         text,
  told_by_entity_id  integer,
  told_by_note       text,
  channel            text,
  happened_at        timestamp with time zone,
  happened_until     timestamp with time zone,
  happened_precision text,
  landing_id         bigint,
  provenance_basis   text,
  event_id           bigint,
  CONSTRAINT journals_pkey PRIMARY KEY (id),
  CONSTRAINT journals_event_fk FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL,
  CONSTRAINT journals_landing_fk FOREIGN KEY (landing_id) REFERENCES landings(id) ON DELETE SET NULL,
  CONSTRAINT journals_told_by_entity_fk FOREIGN KEY (told_by_entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT journals_channel_check CHECK (channel IN ('conversation', 'photo', 'voice', 'text', 'tool', 'sensor', 'archive')),
  CONSTRAINT journals_daemon_is_derived_check CHECK ((written_by IS NULL) OR (written_by NOT LIKE 'daemon:%') OR (NOT (known_as IS DISTINCT FROM 'derived'))),
  CONSTRAINT journals_happened_precision_check CHECK (happened_precision IN ('minute', 'hour', 'day', 'month', 'year', 'era')),
  CONSTRAINT journals_known_as_check CHECK (known_as IN ('lived', 'told', 'read', 'inferred', 'derived', 'unknown')),
  CONSTRAINT journals_reflection_is_derived_check CHECK ((COALESCE(journal_type, 'entry') <> 'reflection') OR (known_as = 'derived')),
  CONSTRAINT journals_told_has_teller_check CHECK ((known_as IS DISTINCT FROM 'told') OR (told_by_entity_id IS NOT NULL) OR (told_by_note IS NOT NULL) OR (provenance_basis IS NOT NULL))
);
CREATE INDEX idx_journals_date ON journals USING btree (entry_date);
CREATE INDEX idx_journals_event_id ON journals USING btree (event_id) WHERE (event_id IS NOT NULL);
CREATE INDEX idx_journals_type ON journals USING btree (journal_type);

-- Images a mind keeps, with the description it gave.
CREATE TABLE images (
  id                 serial,
  path               text NOT NULL,
  description        text NOT NULL,
  context            text,
  emotion            text,
  weight             text DEFAULT 'medium',
  entity_id          integer,
  observation_id     integer,
  charge             text DEFAULT 'fresh',
  created_at         timestamp with time zone DEFAULT now(),
  last_viewed_at     timestamp with time zone,
  view_count         integer DEFAULT 0,
  novelty_score      double precision DEFAULT 1.0,
  last_surfaced_at   timestamp with time zone,
  surface_count      integer DEFAULT 0,
  access_count       integer DEFAULT 0,
  last_accessed_at   timestamp with time zone,
  person_id          integer,
  node_id            integer,
  archived_at        timestamp with time zone,
  known_as           text,
  written_by         text,
  told_by_entity_id  integer,
  told_by_note       text,
  channel            text,
  happened_at        timestamp with time zone,
  happened_until     timestamp with time zone,
  happened_precision text,
  landing_id         bigint,
  provenance_basis   text,
  event_id           bigint,
  CONSTRAINT images_pkey PRIMARY KEY (id),
  CONSTRAINT images_entity_id_fkey FOREIGN KEY (entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT images_event_fk FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL,
  CONSTRAINT images_landing_fk FOREIGN KEY (landing_id) REFERENCES landings(id) ON DELETE SET NULL,
  CONSTRAINT images_observation_id_fkey FOREIGN KEY (observation_id) REFERENCES observations(id) ON DELETE SET NULL,
  CONSTRAINT images_told_by_entity_fk FOREIGN KEY (told_by_entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT images_channel_check CHECK (channel IN ('conversation', 'photo', 'voice', 'text', 'tool', 'sensor', 'archive')),
  CONSTRAINT images_daemon_is_derived_check CHECK ((written_by IS NULL) OR (written_by NOT LIKE 'daemon:%') OR (NOT (known_as IS DISTINCT FROM 'derived'))),
  CONSTRAINT images_happened_precision_check CHECK (happened_precision IN ('minute', 'hour', 'day', 'month', 'year', 'era')),
  CONSTRAINT images_known_as_check CHECK (known_as IN ('lived', 'told', 'read', 'inferred', 'derived', 'unknown')),
  CONSTRAINT images_subject_check CHECK (NOT ((person_id IS NOT NULL) AND (node_id IS NOT NULL))),
  CONSTRAINT images_told_has_teller_check CHECK ((known_as IS DISTINCT FROM 'told') OR (told_by_entity_id IS NOT NULL) OR (told_by_note IS NOT NULL) OR (provenance_basis IS NOT NULL))
);
CREATE INDEX idx_images_archived ON images USING btree (archived_at);
CREATE INDEX idx_images_charge ON images USING btree (charge);
CREATE INDEX idx_images_emotion ON images USING btree (emotion);
CREATE INDEX idx_images_entity ON images USING btree (entity_id);
CREATE INDEX idx_images_event_id ON images USING btree (event_id) WHERE (event_id IS NOT NULL);
CREATE INDEX idx_images_last_surfaced ON images USING btree (last_surfaced_at);
CREATE INDEX idx_images_novelty ON images USING btree (novelty_score);
CREATE INDEX idx_images_weight ON images USING btree (weight);

-- Inner entries written through the drives: quiet wants and small joys.
CREATE TABLE inner_entries (
  id                 bigserial,
  kind               text NOT NULL,
  body               text NOT NULL,
  about              text,
  charge             double precision,
  satisfied_at       timestamp with time zone,
  metadata           jsonb DEFAULT '{}'::jsonb,
  created_at         timestamp with time zone DEFAULT now(),
  archived_at        timestamp with time zone,
  known_as           text,
  written_by         text,
  told_by_entity_id  integer,
  told_by_note       text,
  channel            text,
  happened_at        timestamp with time zone,
  happened_until     timestamp with time zone,
  happened_precision text,
  landing_id         bigint,
  provenance_basis   text,
  CONSTRAINT inner_entries_pkey PRIMARY KEY (id),
  CONSTRAINT inner_entries_landing_fk FOREIGN KEY (landing_id) REFERENCES landings(id) ON DELETE SET NULL,
  CONSTRAINT inner_entries_told_by_entity_fk FOREIGN KEY (told_by_entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT inner_entries_channel_check CHECK (channel IN ('conversation', 'photo', 'voice', 'text', 'tool', 'sensor', 'archive')),
  CONSTRAINT inner_entries_daemon_is_derived_check CHECK ((written_by IS NULL) OR (written_by NOT LIKE 'daemon:%') OR (NOT (known_as IS DISTINCT FROM 'derived'))),
  CONSTRAINT inner_entries_happened_precision_check CHECK (happened_precision IN ('minute', 'hour', 'day', 'month', 'year', 'era')),
  CONSTRAINT inner_entries_kind_check CHECK (kind IN ('quiet_want', 'small_joy')),
  CONSTRAINT inner_entries_known_as_check CHECK (known_as IN ('lived', 'told', 'read', 'inferred', 'derived', 'unknown')),
  CONSTRAINT inner_entries_told_has_teller_check CHECK ((known_as IS DISTINCT FROM 'told') OR (told_by_entity_id IS NOT NULL) OR (told_by_note IS NOT NULL) OR (provenance_basis IS NOT NULL))
);
CREATE INDEX idx_inner_entries ON inner_entries USING btree (kind, created_at DESC);

-- One vector for each embedded row, with the model that made it and a
-- word-search index.
CREATE TABLE embeddings (
  id              text NOT NULL,
  source_type     text NOT NULL,
  source_id       integer NOT NULL,
  embedding       vector(768) NOT NULL,
  content         text,
  metadata        jsonb,
  created_at      timestamp with time zone DEFAULT now(),
  content_tsv     tsvector GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, COALESCE(content, ''))) STORED,
  embedding_model text,
  CONSTRAINT embeddings_pkey PRIMARY KEY (id)
);
CREATE INDEX idx_embeddings_content_tsv ON embeddings USING gin (content_tsv);
CREATE INDEX idx_embeddings_hnsw ON embeddings USING hnsw (embedding vector_cosine_ops);
CREATE INDEX idx_embeddings_reembed ON embeddings USING btree (source_id) WHERE ((metadata ->> 'reembed'::text) = 'true'::text);
CREATE INDEX idx_embeddings_source ON embeddings USING btree (source_type, source_id);

-- Rows that have no vector yet, kept by trigger so word search can find them
-- (see "Embedding waiting").
CREATE TABLE embedding_waiting (
  source_type text NOT NULL,
  source_key  text NOT NULL,
  CONSTRAINT embedding_waiting_pkey PRIMARY KEY (source_type, source_key)
);

-- ============================================================================
-- Links and citations
-- How memories point at one another, and what a derived row was made from.
-- ============================================================================

-- Relations between entities.
CREATE TABLE relations (
  id                 serial,
  from_entity        text NOT NULL,
  to_entity          text NOT NULL,
  relation_type      text NOT NULL,
  from_context       text DEFAULT 'default',
  to_context         text DEFAULT 'default',
  store_in           text DEFAULT 'default',
  created_at         timestamp with time zone DEFAULT now(),
  known_as           text,
  written_by         text,
  told_by_entity_id  integer,
  told_by_note       text,
  channel            text,
  happened_at        timestamp with time zone,
  happened_until     timestamp with time zone,
  happened_precision text,
  landing_id         bigint,
  provenance_basis   text,
  from_entity_id     integer,
  to_entity_id       integer,
  CONSTRAINT relations_pkey PRIMARY KEY (id),
  CONSTRAINT relations_from_entity_fk FOREIGN KEY (from_entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT relations_landing_fk FOREIGN KEY (landing_id) REFERENCES landings(id) ON DELETE SET NULL,
  CONSTRAINT relations_to_entity_fk FOREIGN KEY (to_entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT relations_told_by_entity_fk FOREIGN KEY (told_by_entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT relations_channel_check CHECK (channel IN ('conversation', 'photo', 'voice', 'text', 'tool', 'sensor', 'archive')),
  CONSTRAINT relations_daemon_is_derived_check CHECK ((written_by IS NULL) OR (written_by NOT LIKE 'daemon:%') OR (NOT (known_as IS DISTINCT FROM 'derived'))),
  CONSTRAINT relations_happened_precision_check CHECK (happened_precision IN ('minute', 'hour', 'day', 'month', 'year', 'era')),
  CONSTRAINT relations_known_as_check CHECK (known_as IN ('lived', 'told', 'read', 'inferred', 'derived', 'unknown')),
  CONSTRAINT relations_told_has_teller_check CHECK ((known_as IS DISTINCT FROM 'told') OR (told_by_entity_id IS NOT NULL) OR (told_by_note IS NOT NULL) OR (provenance_basis IS NOT NULL))
);
CREATE INDEX idx_relations_from_entity ON relations USING btree (from_entity);
CREATE INDEX idx_relations_from_entity_id ON relations USING btree (from_entity_id);
CREATE INDEX idx_relations_to_entity ON relations USING btree (to_entity);
CREATE INDEX idx_relations_to_entity_id ON relations USING btree (to_entity_id);

-- Links between memories: one rests on, continues, resolves or overturns
-- another.
CREATE TABLE memory_links (
  id               bigserial,
  from_table       text NOT NULL,
  from_id          text NOT NULL,
  to_table         text NOT NULL,
  to_id            text NOT NULL,
  family           text NOT NULL,
  kind             text,
  status           text NOT NULL,
  known_as         text NOT NULL,
  written_by       text NOT NULL,
  confirmed_by     text,
  quote            text,
  quote_start      integer,
  quote_end        integer,
  judgment         text,
  prompted         boolean DEFAULT false NOT NULL,
  reason           text,
  shadow           boolean DEFAULT false NOT NULL,
  created_at       timestamp with time zone DEFAULT now() NOT NULL,
  resolved_at      timestamp with time zone,
  resolution_note  text,
  strength         real DEFAULT 1 NOT NULL,
  last_followed_at timestamp with time zone,
  CONSTRAINT memory_links_pkey PRIMARY KEY (id),
  CONSTRAINT memory_links_confirmed_check CHECK (((confirmed_by IS NULL) OR (confirmed_by = 'self') OR (confirmed_by LIKE 'self:%')) AND ((status <> 'confirmed') OR (confirmed_by IS NOT NULL) OR (written_by = 'self') OR (written_by LIKE 'self:%'))),
  CONSTRAINT memory_links_daemon_check CHECK (((written_by LIKE 'daemon:%') = (known_as = 'derived')) AND ((written_by NOT LIKE 'daemon:%') OR (quote IS NOT NULL) OR (judgment IS NOT NULL)) AND ((written_by LIKE 'daemon:%') OR ((quote IS NULL) AND (judgment IS NULL)))),
  CONSTRAINT memory_links_family_check CHECK (family IN ('derivation', 'history')),
  CONSTRAINT memory_links_from_table_check CHECK (from_table IN ('observations', 'journals', 'events', 'identity', 'compass', 'threads', 'tensions', 'inner_entries', 'relational_state')),
  CONSTRAINT memory_links_kind_check CHECK ((kind IS NULL) OR (kind IN ('continues', 'resolves', 'overturned', 'restates', 'resonates', 'changed_mind', 'kept_despite'))),
  CONSTRAINT memory_links_known_as_check CHECK (known_as IN ('lived', 'inferred', 'derived', 'unknown')),
  CONSTRAINT memory_links_not_itself_check CHECK (NOT ((from_table = to_table) AND (from_id = to_id))),
  CONSTRAINT memory_links_quote_check CHECK (((quote_start IS NULL) = (quote_end IS NULL)) AND ((quote_start IS NULL) OR ((quote IS NOT NULL) AND (quote_start >= 0) AND (quote_end > quote_start)))),
  CONSTRAINT memory_links_reason_check CHECK ((written_by NOT LIKE 'daemon:%') OR (reason IS NULL) OR (confirmed_by IS NOT NULL)),
  CONSTRAINT memory_links_resolved_check CHECK (((status <> 'proposed') OR (resolved_at IS NULL)) AND ((status NOT IN ('declined', 'retracted')) OR (resolved_at IS NOT NULL)) AND ((resolution_note IS NULL) OR (status IN ('declined', 'retracted')))),
  CONSTRAINT memory_links_shadow_check CHECK ((NOT shadow) OR ((written_by LIKE 'daemon:%') AND (status <> 'confirmed'))),
  CONSTRAINT memory_links_status_check CHECK (status IN ('proposed', 'confirmed', 'declined', 'retracted')),
  CONSTRAINT memory_links_strength_check CHECK ((strength >= 0) AND (strength <= 1)),
  CONSTRAINT memory_links_text_check CHECK (((reason IS NULL) OR (btrim(reason) <> '')) AND ((judgment IS NULL) OR (btrim(judgment) <> '')) AND ((quote IS NULL) OR (btrim(quote) <> '')) AND ((resolution_note IS NULL) OR (btrim(resolution_note) <> ''))),
  CONSTRAINT memory_links_to_table_check CHECK (to_table IN ('observations', 'journals', 'events', 'identity', 'compass')),
  CONSTRAINT memory_links_written_by_check CHECK ((written_by = 'self') OR (written_by ~ '^(self|daemon):[a-z][a-z0-9_]{0,31}$'))
);
CREATE INDEX idx_memory_links_from ON memory_links USING btree (from_table, from_id);
CREATE INDEX idx_memory_links_to ON memory_links USING btree (to_table, to_id);
CREATE UNIQUE INDEX memory_links_live_key ON memory_links USING btree (from_table, from_id, to_table, to_id, COALESCE(kind, ''::text)) WHERE ((status = ANY (ARRAY['proposed'::text, 'confirmed'::text])) AND (NOT shadow));
CREATE UNIQUE INDEX memory_links_shadow_key ON memory_links USING btree (from_table, from_id, to_table, to_id, COALESCE(kind, ''::text)) WHERE ((status = ANY (ARRAY['proposed'::text, 'confirmed'::text])) AND shadow);

-- What a row a pass derived (a dream, a reflection, a gist) was made from.
CREATE TABLE citations (
  derived_table text NOT NULL,
  derived_id    bigint NOT NULL,
  source_table  text NOT NULL,
  source_id     text NOT NULL,
  role          text NOT NULL,
  pass          text NOT NULL,
  created_at    timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT citations_pkey PRIMARY KEY (derived_table, derived_id, source_table, source_id, role),
  CONSTRAINT citations_role_check CHECK (role IN ('summarizes', 'reflects_on', 'fragment', 'inferred_from', 'gathered_from', 'proposed_by'))
);
CREATE INDEX idx_citations_source ON citations USING btree (source_table, source_id);

-- ============================================================================
-- Threads and context
-- What a mind is holding open.
-- ============================================================================

-- Areas that threads are grouped under.
CREATE TABLE thread_areas (
  id         serial,
  name       text NOT NULL,
  parent_id  integer,
  "position" integer DEFAULT 0 NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  written_by text,
  CONSTRAINT thread_areas_pkey PRIMARY KEY (id),
  CONSTRAINT thread_areas_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES thread_areas(id) ON DELETE SET NULL,
  CONSTRAINT thread_areas_name_check CHECK ((btrim(name) <> '') AND (char_length(name) <= 60)),
  CONSTRAINT thread_areas_parent_check CHECK (parent_id IS DISTINCT FROM id)
);
CREATE UNIQUE INDEX thread_areas_name_key ON thread_areas USING btree (COALESCE(parent_id, 0), lower(name));

-- Intentions that last across sessions.
CREATE TABLE threads (
  id                   text NOT NULL,
  thread_type          text NOT NULL,
  content              text NOT NULL,
  context              text,
  priority             text DEFAULT 'medium',
  status               text DEFAULT 'active',
  source               text DEFAULT 'simon',
  notes                text,
  created_at           timestamp with time zone DEFAULT now(),
  updated_at           timestamp with time zone DEFAULT now(),
  resolved_at          timestamp with time zone,
  resolution           text,
  known_as             text,
  written_by           text,
  told_by_entity_id    integer,
  told_by_note         text,
  channel              text,
  happened_at          timestamp with time zone,
  happened_until       timestamp with time zone,
  happened_precision   text,
  landing_id           bigint,
  provenance_basis     text,
  title                text,
  area_id              integer,
  waiting_on           text,
  waiting_on_entity_id integer,
  waiting_until        date,
  resurface_at         date,
  priority_set_at      timestamp with time zone,
  merged_into          text,
  CONSTRAINT threads_pkey PRIMARY KEY (id),
  CONSTRAINT threads_area_fk FOREIGN KEY (area_id) REFERENCES thread_areas(id) ON DELETE SET NULL,
  CONSTRAINT threads_landing_fk FOREIGN KEY (landing_id) REFERENCES landings(id) ON DELETE SET NULL,
  CONSTRAINT threads_merged_into_fk FOREIGN KEY (merged_into) REFERENCES threads(id) ON DELETE SET NULL,
  CONSTRAINT threads_told_by_entity_fk FOREIGN KEY (told_by_entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT threads_waiting_on_fk FOREIGN KEY (waiting_on_entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT threads_channel_check CHECK (channel IN ('conversation', 'photo', 'voice', 'text', 'tool', 'sensor', 'archive')),
  CONSTRAINT threads_daemon_is_derived_check CHECK ((written_by IS NULL) OR (written_by NOT LIKE 'daemon:%') OR (NOT (known_as IS DISTINCT FROM 'derived'))),
  CONSTRAINT threads_happened_precision_check CHECK (happened_precision IN ('minute', 'hour', 'day', 'month', 'year', 'era')),
  CONSTRAINT threads_known_as_check CHECK (known_as IN ('lived', 'told', 'read', 'inferred', 'derived', 'unknown')),
  CONSTRAINT threads_merged_into_check CHECK ((merged_into IS NULL) OR (merged_into <> id)),
  CONSTRAINT threads_priority_check CHECK (priority IN ('low', 'medium', 'high', 'urgent', 'critical')),
  CONSTRAINT threads_status_check CHECK (status IN ('active', 'resolved')),
  CONSTRAINT threads_thread_type_check CHECK (thread_type IN ('intention', 'task', 'handoff', 'explore', 'idea', 'project', 'creative', 'relational')),
  CONSTRAINT threads_title_check CHECK ((title IS NULL) OR ((btrim(title) <> '') AND (char_length(title) <= 80))),
  CONSTRAINT threads_told_has_teller_check CHECK ((known_as IS DISTINCT FROM 'told') OR (told_by_entity_id IS NOT NULL) OR (told_by_note IS NOT NULL) OR (provenance_basis IS NOT NULL))
);
CREATE INDEX idx_threads_area_active ON threads USING btree (area_id) WHERE (status = 'active'::text);
CREATE INDEX idx_threads_resurface_active ON threads USING btree (resurface_at) WHERE ((status = 'active'::text) AND (resurface_at IS NOT NULL));
CREATE INDEX idx_threads_status ON threads USING btree (status);

-- Which entities a thread is about.
CREATE TABLE thread_entities (
  id         serial,
  thread_id  text NOT NULL,
  entity_id  integer NOT NULL,
  role       text DEFAULT 'mentioned' NOT NULL,
  created_at timestamp with time zone DEFAULT now(),
  CONSTRAINT thread_entities_pkey PRIMARY KEY (id),
  CONSTRAINT thread_entities_thread_id_entity_id_role_key UNIQUE (thread_id, entity_id, role),
  CONSTRAINT thread_entities_entity_id_fkey FOREIGN KEY (entity_id) REFERENCES entities(id) ON DELETE CASCADE,
  CONSTRAINT thread_entities_thread_id_fkey FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE
);
CREATE INDEX idx_thread_entities_entity ON thread_entities USING btree (entity_id);
CREATE INDEX idx_thread_entities_thread ON thread_entities USING btree (thread_id);

-- The history of amending a thread.
CREATE TABLE thread_versions (
  id          serial,
  thread_id   text NOT NULL,
  version_num integer NOT NULL,
  title       text,
  content     text NOT NULL,
  priority    text,
  area_id     integer,
  edited_at   timestamp with time zone DEFAULT now() NOT NULL,
  edited_by   text NOT NULL,
  note        text,
  CONSTRAINT thread_versions_pkey PRIMARY KEY (id),
  CONSTRAINT thread_versions_thread_id_version_num_key UNIQUE (thread_id, version_num),
  CONSTRAINT thread_versions_thread_fk FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE CASCADE,
  CONSTRAINT thread_versions_check CHECK ((version_num >= 1) AND (btrim(edited_by) <> '') AND ((title IS NULL) OR (char_length(title) <= 80)))
);

-- Productive contradictions a mind is holding.
CREATE TABLE tensions (
  id           text NOT NULL,
  pole_a       text NOT NULL,
  pole_b       text NOT NULL,
  context      text,
  visits       integer DEFAULT 0,
  created_at   timestamp with time zone DEFAULT now(),
  last_visited timestamp with time zone,
  resolved_at  timestamp with time zone,
  resolution   text,
  CONSTRAINT tensions_pkey PRIMARY KEY (id)
);
CREATE INDEX idx_tensions_created ON tensions USING btree (created_at DESC);
CREATE INDEX idx_tensions_status ON tensions USING btree (resolved_at);

-- Short-lived situational context.
CREATE TABLE context_entries (
  id                 text NOT NULL,
  scope              text NOT NULL,
  content            text NOT NULL,
  links              text DEFAULT '[]',
  updated_at         timestamp with time zone DEFAULT now(),
  known_as           text,
  written_by         text,
  told_by_entity_id  integer,
  told_by_note       text,
  channel            text,
  happened_at        timestamp with time zone,
  happened_until     timestamp with time zone,
  happened_precision text,
  landing_id         bigint,
  provenance_basis   text,
  CONSTRAINT context_entries_pkey PRIMARY KEY (id),
  CONSTRAINT context_entries_landing_fk FOREIGN KEY (landing_id) REFERENCES landings(id) ON DELETE SET NULL,
  CONSTRAINT context_entries_told_by_entity_fk FOREIGN KEY (told_by_entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT context_entries_channel_check CHECK (channel IN ('conversation', 'photo', 'voice', 'text', 'tool', 'sensor', 'archive')),
  CONSTRAINT context_entries_daemon_is_derived_check CHECK ((written_by IS NULL) OR (written_by NOT LIKE 'daemon:%') OR (NOT (known_as IS DISTINCT FROM 'derived'))),
  CONSTRAINT context_entries_happened_precision_check CHECK (happened_precision IN ('minute', 'hour', 'day', 'month', 'year', 'era')),
  CONSTRAINT context_entries_known_as_check CHECK (known_as IN ('lived', 'told', 'read', 'inferred', 'derived', 'unknown')),
  CONSTRAINT context_entries_told_has_teller_check CHECK ((known_as IS DISTINCT FROM 'told') OR (told_by_entity_id IS NOT NULL) OR (told_by_note IS NOT NULL) OR (provenance_basis IS NOT NULL))
);
CREATE INDEX idx_context_scope ON context_entries USING btree (scope);

-- ============================================================================
-- Affect and weather
-- How it feels: one affect row for each felt thing, the mood over time, and
-- feeling toward people.
-- ============================================================================

-- One row for each felt thing: words, valence and arousal, who scored them,
-- what they are about. Kept in step with the memory tables by trigger (see
-- "Affect projection").
CREATE TABLE affect (
  id                bigserial,
  words             text NOT NULL,
  intensity         text,
  valence           real,
  arousal           real,
  scored_by         text DEFAULT 'none' NOT NULL,
  target_entity_id  integer,
  organ             text NOT NULL,
  counts_for_mood   boolean DEFAULT true NOT NULL,
  felt_at           timestamp with time zone,
  felt_precision    text,
  recorded_at       timestamp with time zone DEFAULT now() NOT NULL,
  event_id          bigint,
  known_as          text NOT NULL,
  told_by_entity_id integer,
  told_by_note      text,
  written_by        text NOT NULL,
  landing_id        bigint,
  retracted_at      timestamp with time zone,
  retraction_note   text,
  provenance_basis  text,
  legacy_table      text,
  legacy_id         bigint,
  CONSTRAINT affect_pkey PRIMARY KEY (id),
  CONSTRAINT affect_legacy_table_legacy_id_key UNIQUE (legacy_table, legacy_id),
  CONSTRAINT affect_event_id_fkey FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL,
  CONSTRAINT affect_landing_id_fkey FOREIGN KEY (landing_id) REFERENCES landings(id) ON DELETE SET NULL,
  CONSTRAINT affect_target_entity_id_fkey FOREIGN KEY (target_entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT affect_told_by_entity_id_fkey FOREIGN KEY (told_by_entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT affect_arousal_check CHECK ((arousal >= 0) AND (arousal <= 1)),
  CONSTRAINT affect_check CHECK ((legacy_table IS NULL) = (legacy_id IS NULL)),
  CONSTRAINT affect_check1 CHECK ((valence IS NULL) = (arousal IS NULL)),
  CONSTRAINT affect_check2 CHECK ((scored_by = 'none') = (valence IS NULL)),
  CONSTRAINT affect_check3 CHECK ((organ NOT IN ('drives', 'self_read')) OR (NOT counts_for_mood)),
  CONSTRAINT affect_check4 CHECK ((felt_precision IS NULL) OR (felt_at IS NOT NULL)),
  CONSTRAINT affect_felt_precision_check CHECK (felt_precision IN ('minute', 'hour', 'day', 'month', 'year', 'era')),
  CONSTRAINT affect_intensity_check CHECK (intensity IN ('whisper', 'present', 'strong', 'overwhelming')),
  CONSTRAINT affect_known_as_check CHECK (known_as IN ('lived', 'told', 'read', 'inferred', 'unknown')),
  CONSTRAINT affect_legacy_table_check CHECK (legacy_table IN ('observations', 'journals', 'images', 'relational_state', 'inner_entries', 'self_reads', 'drive_events')),
  CONSTRAINT affect_organ_check CHECK (organ ~ '^[a-z][a-z_]{2,23}$'),
  CONSTRAINT affect_scored_by_check CHECK (scored_by IN ('self', 'mind_lexicon', 'shared_lexicon', 'none')),
  CONSTRAINT affect_valence_check CHECK ((valence >= -1) AND (valence <= 1)),
  CONSTRAINT affect_words_check CHECK (btrim(words) <> ''),
  CONSTRAINT affect_written_by_check CHECK (written_by NOT LIKE 'daemon:%')
);
CREATE INDEX idx_affect_event ON affect USING btree (event_id) WHERE (event_id IS NOT NULL);
CREATE INDEX idx_affect_felt_at ON affect USING btree (felt_at DESC) WHERE (felt_at IS NOT NULL);
CREATE INDEX idx_affect_recorded_at ON affect USING btree (recorded_at DESC);
CREATE INDEX idx_affect_target ON affect USING btree (target_entity_id, COALESCE(felt_at, recorded_at) DESC) WHERE ((target_entity_id IS NOT NULL) AND (retracted_at IS NULL));

-- The mood, sampled over time.
CREATE TABLE mood_log (
  id        serial,
  logged_at timestamp with time zone DEFAULT now(),
  dominant  text,
  valence   double precision,
  arousal   double precision,
  signals   integer,
  coverage  double precision,
  CONSTRAINT mood_log_pkey PRIMARY KEY (id)
);
CREATE INDEX idx_mood_log_logged_at ON mood_log USING btree (logged_at);

-- How a mind feels toward a person.
CREATE TABLE relational_state (
  id              serial,
  person          text NOT NULL,
  feeling         text NOT NULL,
  intensity       text NOT NULL,
  "timestamp"     timestamp with time zone DEFAULT now(),
  entity_id       integer,
  retracted_at    timestamp with time zone,
  retraction_note text,
  CONSTRAINT relational_state_pkey PRIMARY KEY (id),
  CONSTRAINT relational_state_entity_fk FOREIGN KEY (entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT relational_state_intensity_check CHECK (intensity IN ('whisper', 'present', 'strong', 'overwhelming'))
);
CREATE INDEX idx_relational_person ON relational_state USING btree (person);
CREATE INDEX idx_relational_state_entity_id ON relational_state USING btree (entity_id);

-- Sudden strong feeling, to be acknowledged.
CREATE TABLE startles (
  id              serial,
  observation_id  integer,
  content         text,
  valence         double precision,
  arousal         double precision,
  created_at      timestamp with time zone DEFAULT now(),
  acknowledged_at timestamp with time zone,
  affect_id       bigint,
  CONSTRAINT startles_pkey PRIMARY KEY (id),
  CONSTRAINT startles_affect_fk FOREIGN KEY (affect_id) REFERENCES affect(id) ON DELETE SET NULL
);
CREATE INDEX idx_startles_acked_created ON startles USING btree (acknowledged_at, created_at);

-- A mind's own words for feeling, with where each sits on valence and arousal.
CREATE TABLE mind_lexicon (
  term       text NOT NULL,
  valence    real NOT NULL,
  arousal    real NOT NULL,
  note       text,
  source     text DEFAULT 'self' NOT NULL,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT mind_lexicon_pkey PRIMARY KEY (term),
  CONSTRAINT mind_lexicon_arousal_check CHECK ((arousal >= 0) AND (arousal <= 1)),
  CONSTRAINT mind_lexicon_source_check CHECK (source IN ('self', 'tend')),
  CONSTRAINT mind_lexicon_term_check CHECK ((term = lower(btrim(term))) AND (term <> '')),
  CONSTRAINT mind_lexicon_valence_check CHECK ((valence >= -1) AND (valence <= 1))
);

-- ============================================================================
-- Dreams
-- The night: what is composed, what rises, and the daemon's state.
-- ============================================================================

-- Dreams composed at night, surfaced, kept or let go.
CREATE TABLE dreams (
  id                 serial,
  dream_date         text NOT NULL,
  content            text NOT NULL,
  emotional_seed     text,
  fragments          text,
  recurring_dream_id integer,
  recurrence_count   integer DEFAULT 0,
  created_at         timestamp with time zone DEFAULT now(),
  vectorized_at      timestamp with time zone,
  composed_by        text,
  known_as           text,
  written_by         text,
  told_by_entity_id  integer,
  told_by_note       text,
  channel            text,
  happened_at        timestamp with time zone,
  happened_until     timestamp with time zone,
  happened_precision text,
  landing_id         bigint,
  provenance_basis   text,
  recurrence_formula text,
  CONSTRAINT dreams_pkey PRIMARY KEY (id),
  CONSTRAINT dreams_landing_fk FOREIGN KEY (landing_id) REFERENCES landings(id) ON DELETE SET NULL,
  CONSTRAINT dreams_recurring_dream_id_fkey FOREIGN KEY (recurring_dream_id) REFERENCES dreams(id) ON DELETE SET NULL,
  CONSTRAINT dreams_told_by_entity_fk FOREIGN KEY (told_by_entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT dreams_channel_check CHECK (channel IN ('conversation', 'photo', 'voice', 'text', 'tool', 'sensor', 'archive')),
  CONSTRAINT dreams_daemon_is_derived_check CHECK ((written_by IS NULL) OR (written_by NOT LIKE 'daemon:%') OR (NOT (known_as IS DISTINCT FROM 'derived'))),
  CONSTRAINT dreams_happened_precision_check CHECK (happened_precision IN ('minute', 'hour', 'day', 'month', 'year', 'era')),
  CONSTRAINT dreams_is_derived_check CHECK (known_as = 'derived'),
  CONSTRAINT dreams_known_as_check CHECK (known_as IN ('lived', 'told', 'read', 'inferred', 'derived', 'unknown')),
  CONSTRAINT dreams_recurrence_formula_check CHECK (recurrence_formula IN ('v1', 'v2')),
  CONSTRAINT dreams_told_has_teller_check CHECK ((known_as IS DISTINCT FROM 'told') OR (told_by_entity_id IS NOT NULL) OR (told_by_note IS NOT NULL) OR (provenance_basis IS NOT NULL))
);
CREATE INDEX idx_dreams_date ON dreams USING btree (dream_date);
CREATE INDEX idx_dreams_recurring ON dreams USING btree (recurring_dream_id);

-- Memories that rose unprompted, and whether they were shown or touched.
CREATE TABLE risen (
  id          bigserial,
  risen_at    timestamp with time zone DEFAULT now() NOT NULL,
  source_type text NOT NULL,
  source_id   bigint NOT NULL,
  cue_id      bigint,
  score       real,
  shown_at    timestamp with time zone,
  touched_at  timestamp with time zone,
  CONSTRAINT risen_pkey PRIMARY KEY (id),
  CONSTRAINT risen_source_type_check CHECK (source_type IN ('observation', 'image'))
);
CREATE UNIQUE INDEX risen_unshown_once ON risen USING btree (source_type, source_id) WHERE (shown_at IS NULL);

-- The daemon's processing state.
CREATE TABLE subconscious (
  id         serial,
  state_type text NOT NULL,
  data       text NOT NULL,
  updated_at timestamp with time zone DEFAULT now(),
  CONSTRAINT subconscious_pkey PRIMARY KEY (id)
);
CREATE INDEX idx_subconscious_type ON subconscious USING btree (state_type);

-- ============================================================================
-- Drives
-- The wanting layer.
-- ============================================================================

-- The drives a mind has, one row each.
CREATE TABLE drives (
  drive            text NOT NULL,
  panksepp_system  text,
  display_name     text,
  baseline         double precision DEFAULT 0.2,
  floor            double precision DEFAULT 0.0,
  ceiling          double precision DEFAULT 1.0,
  half_life_hours  double precision DEFAULT 8.0,
  env_sensitivity  jsonb DEFAULT '{}'::jsonb,
  body_feel        jsonb DEFAULT '[]'::jsonb,
  action_bias      jsonb DEFAULT '[]'::jsonb,
  regulation_note  text,
  enabled          boolean DEFAULT true,
  metadata         jsonb DEFAULT '{}'::jsonb,
  created_at       timestamp with time zone DEFAULT now(),
  updated_at       timestamp with time zone DEFAULT now(),
  touch_affinities jsonb DEFAULT '{}'::jsonb,
  CONSTRAINT drives_pkey PRIMARY KEY (drive)
);

-- A drive's state over time.
CREATE TABLE drive_states (
  id         bigserial,
  state_type text NOT NULL,
  level      double precision,
  content    jsonb DEFAULT '{}'::jsonb,
  source     text DEFAULT 'perceive',
  created_at timestamp with time zone DEFAULT now(),
  CONSTRAINT drive_states_pkey PRIMARY KEY (id)
);
CREATE INDEX idx_drive_states_lookup ON drive_states USING btree (state_type, created_at DESC, id DESC);
CREATE INDEX idx_drive_states_retention ON drive_states USING btree (created_at) WHERE ((source = 'tick'::text) OR (state_type = 'environment:house'::text));
CREATE INDEX idx_drive_states_type_c ON drive_states USING btree (state_type COLLATE "C");

-- What happened to a drive: touches, perceptions, safewords.
CREATE TABLE drive_events (
  id           bigserial,
  perception   text,
  appraisal    jsonb DEFAULT '{}'::jsonb,
  drive_deltas jsonb DEFAULT '{}'::jsonb,
  advisory     text,
  created_at   timestamp with time zone DEFAULT now(),
  CONSTRAINT drive_events_pkey PRIMARY KEY (id)
);
CREATE INDEX idx_drive_events_at ON drive_events USING btree (created_at DESC);

-- ============================================================================
-- Predictions and lessons
-- Claims a mind has made, and what it learned.
-- ============================================================================

-- The ledger of claims; past me is a party to it, not an authority.
CREATE TABLE predictions (
  id                 bigserial,
  claim              text NOT NULL,
  expect_by          date,
  made_at            timestamp with time zone DEFAULT now() NOT NULL,
  status             text DEFAULT 'open' NOT NULL,
  resolved_at        timestamp with time zone,
  resolution         text,
  contested_by       bigint,
  known_as           text,
  written_by         text,
  told_by_entity_id  integer,
  told_by_note       text,
  channel            text,
  happened_at        timestamp with time zone,
  happened_until     timestamp with time zone,
  happened_precision text,
  landing_id         bigint,
  provenance_basis   text,
  lesson             text,
  evidence_table     text,
  evidence_id        bigint,
  due_shown_at       timestamp with time zone,
  CONSTRAINT predictions_pkey PRIMARY KEY (id),
  CONSTRAINT predictions_contested_by_fkey FOREIGN KEY (contested_by) REFERENCES predictions(id),
  CONSTRAINT predictions_landing_fk FOREIGN KEY (landing_id) REFERENCES landings(id) ON DELETE SET NULL,
  CONSTRAINT predictions_told_by_entity_fk FOREIGN KEY (told_by_entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT predictions_channel_check CHECK (channel IN ('conversation', 'photo', 'voice', 'text', 'tool', 'sensor', 'archive')),
  CONSTRAINT predictions_daemon_is_derived_check CHECK ((written_by IS NULL) OR (written_by NOT LIKE 'daemon:%') OR (NOT (known_as IS DISTINCT FROM 'derived'))),
  CONSTRAINT predictions_evidence_check CHECK (((evidence_table IS NULL) AND (evidence_id IS NULL)) OR ((evidence_table IN ('observations', 'journals', 'events')) AND (evidence_id IS NOT NULL) AND (evidence_id > 0))),
  CONSTRAINT predictions_happened_precision_check CHECK (happened_precision IN ('minute', 'hour', 'day', 'month', 'year', 'era')),
  CONSTRAINT predictions_known_as_check CHECK (known_as IN ('lived', 'told', 'read', 'inferred', 'derived', 'unknown')),
  CONSTRAINT predictions_lesson_check CHECK ((lesson IS NULL) OR ((char_length(btrim(lesson)) >= 1) AND (char_length(btrim(lesson)) <= 1000))),
  CONSTRAINT predictions_status_check CHECK (status IN ('open', 'held', 'failed', 'withdrawn', 'contested')),
  CONSTRAINT predictions_told_has_teller_check CHECK ((known_as IS DISTINCT FROM 'told') OR (told_by_entity_id IS NOT NULL) OR (told_by_note IS NOT NULL) OR (provenance_basis IS NOT NULL))
);
CREATE INDEX idx_predictions_contested_by ON predictions USING btree (contested_by) WHERE (contested_by IS NOT NULL);
CREATE INDEX idx_predictions_status_made_at ON predictions USING btree (status, made_at);

-- Lessons a mind kept, and the memories they rest on.
CREATE TABLE lessons (
  id               bigserial,
  text             text NOT NULL,
  goal             text,
  task_kind        text,
  failure_mode     text,
  broke            text,
  cue_text         text NOT NULL,
  evidence         jsonb DEFAULT '[]'::jsonb NOT NULL,
  strength         real DEFAULT 0 NOT NULL,
  uses             integer DEFAULT 0 NOT NULL,
  shown_count      integer DEFAULT 0 NOT NULL,
  wrong_count      integer DEFAULT 0 NOT NULL,
  last_used_at     timestamp with time zone,
  status           text DEFAULT 'kept' NOT NULL,
  parent_lesson_id bigint,
  source           text NOT NULL,
  prediction_id    bigint,
  known_as         text NOT NULL,
  written_by       text NOT NULL,
  confirmed_by     text,
  retired_at       timestamp with time zone,
  retired_note     text,
  created_at       timestamp with time zone DEFAULT now() NOT NULL,
  updated_at       timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT lessons_pkey PRIMARY KEY (id),
  CONSTRAINT lessons_parent_lesson_id_fkey FOREIGN KEY (parent_lesson_id) REFERENCES lessons(id) ON DELETE SET NULL,
  CONSTRAINT lessons_cited_check CHECK ((known_as <> 'derived') OR
CASE
    WHEN (jsonb_typeof(evidence) = 'array') THEN (jsonb_array_length(evidence) >= 1)
    ELSE false
END),
  CONSTRAINT lessons_confirmed_check CHECK ((confirmed_by IS NULL) OR (confirmed_by = 'self') OR (confirmed_by LIKE 'self:%')),
  CONSTRAINT lessons_counts_check CHECK ((strength >= 0) AND (uses >= 0) AND (shown_count >= 0) AND (wrong_count >= 0)),
  CONSTRAINT lessons_daemon_check CHECK ((written_by LIKE 'daemon:%') = (known_as = 'derived')),
  CONSTRAINT lessons_evidence_check CHECK (jsonb_typeof(evidence) = 'array'),
  CONSTRAINT lessons_known_as_check CHECK (known_as IN ('inferred', 'derived')),
  CONSTRAINT lessons_source_check CHECK (source IN ('self', 'tend', 'prediction')),
  CONSTRAINT lessons_status_check CHECK (status IN ('kept', 'retired')),
  CONSTRAINT lessons_text_check CHECK ((btrim(text) <> '') AND (btrim(cue_text) <> '') AND (char_length(text) <= 600))
);
CREATE INDEX idx_lessons_status_used ON lessons USING btree (status, last_used_at DESC);

-- What happened when a lesson was used.
CREATE TABLE lesson_outcomes (
  id              bigserial,
  lesson_id       bigint NOT NULL,
  at              timestamp with time zone DEFAULT now() NOT NULL,
  outcome         text NOT NULL,
  note            text,
  by              text NOT NULL,
  child_lesson_id bigint,
  CONSTRAINT lesson_outcomes_pkey PRIMARY KEY (id),
  CONSTRAINT lesson_outcomes_lesson_id_fkey FOREIGN KEY (lesson_id) REFERENCES lessons(id) ON DELETE CASCADE,
  CONSTRAINT lesson_outcomes_by_check CHECK ((btrim(by) <> '') AND ((note IS NULL) OR (btrim(note) <> ''))),
  CONSTRAINT lesson_outcomes_outcome_check CHECK (outcome IN ('helped', 'wrong', 'retired', 'broke'))
);
CREATE INDEX idx_lesson_outcomes_lesson ON lesson_outcomes USING btree (lesson_id, at);

-- ============================================================================
-- Identity and values
-- Who a mind is and what it stands for, and how both have changed.
-- ============================================================================

-- The spine: identity lines.
CREATE TABLE identity (
  id                 serial,
  section            text NOT NULL,
  content            text NOT NULL,
  weight             double precision DEFAULT 0.7,
  connections        text DEFAULT '[]',
  "timestamp"        timestamp with time zone DEFAULT now(),
  kind               text NOT NULL,
  archived_at        timestamp with time zone,
  known_as           text,
  written_by         text,
  told_by_entity_id  integer,
  told_by_note       text,
  channel            text,
  happened_at        timestamp with time zone,
  happened_until     timestamp with time zone,
  happened_precision text,
  landing_id         bigint,
  provenance_basis   text,
  CONSTRAINT identity_pkey PRIMARY KEY (id),
  CONSTRAINT identity_landing_fk FOREIGN KEY (landing_id) REFERENCES landings(id) ON DELETE SET NULL,
  CONSTRAINT identity_told_by_entity_fk FOREIGN KEY (told_by_entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT identity_channel_check CHECK (channel IN ('conversation', 'photo', 'voice', 'text', 'tool', 'sensor', 'archive')),
  CONSTRAINT identity_daemon_is_derived_check CHECK ((written_by IS NULL) OR (written_by NOT LIKE 'daemon:%') OR (NOT (known_as IS DISTINCT FROM 'derived'))),
  CONSTRAINT identity_happened_precision_check CHECK (happened_precision IN ('minute', 'hour', 'day', 'month', 'year', 'era')),
  CONSTRAINT identity_known_as_check CHECK (known_as IN ('lived', 'told', 'read', 'inferred', 'derived', 'unknown')),
  CONSTRAINT identity_told_has_teller_check CHECK ((known_as IS DISTINCT FROM 'told') OR (told_by_entity_id IS NOT NULL) OR (told_by_note IS NOT NULL) OR (provenance_basis IS NOT NULL))
);
CREATE INDEX idx_identity_kind ON identity USING btree (kind);
CREATE INDEX idx_identity_section ON identity USING btree (section);

-- Values, beliefs, boundaries and commitments.
CREATE TABLE compass (
  id                 serial,
  kind               text NOT NULL,
  content            text NOT NULL,
  weight             double precision DEFAULT 0.7,
  asserted_count     integer DEFAULT 0,
  last_asserted_at   timestamp with time zone,
  source_identity_id integer,
  created_at         timestamp with time zone DEFAULT now(),
  known_as           text,
  written_by         text,
  told_by_entity_id  integer,
  told_by_note       text,
  channel            text,
  happened_at        timestamp with time zone,
  happened_until     timestamp with time zone,
  happened_precision text,
  landing_id         bigint,
  provenance_basis   text,
  CONSTRAINT compass_pkey PRIMARY KEY (id),
  CONSTRAINT compass_landing_fk FOREIGN KEY (landing_id) REFERENCES landings(id) ON DELETE SET NULL,
  CONSTRAINT compass_source_identity_id_fkey FOREIGN KEY (source_identity_id) REFERENCES identity(id) ON DELETE SET NULL,
  CONSTRAINT compass_told_by_entity_fk FOREIGN KEY (told_by_entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT compass_channel_check CHECK (channel IN ('conversation', 'photo', 'voice', 'text', 'tool', 'sensor', 'archive')),
  CONSTRAINT compass_daemon_is_derived_check CHECK ((written_by IS NULL) OR (written_by NOT LIKE 'daemon:%') OR (NOT (known_as IS DISTINCT FROM 'derived'))),
  CONSTRAINT compass_happened_precision_check CHECK (happened_precision IN ('minute', 'hour', 'day', 'month', 'year', 'era')),
  CONSTRAINT compass_kind_check CHECK (kind IN ('value', 'belief', 'ideology', 'boundary', 'commitment')),
  CONSTRAINT compass_known_as_check CHECK (known_as IN ('lived', 'told', 'read', 'inferred', 'derived', 'unknown')),
  CONSTRAINT compass_told_has_teller_check CHECK ((known_as IS DISTINCT FROM 'told') OR (told_by_entity_id IS NOT NULL) OR (told_by_note IS NOT NULL) OR (provenance_basis IS NOT NULL))
);
CREATE INDEX compass_kind_idx ON compass USING btree (kind);
CREATE INDEX compass_last_asserted_idx ON compass USING btree (last_asserted_at);

-- Earlier states of a compass row.
CREATE TABLE compass_history (
  id          bigserial,
  compass_id  integer NOT NULL,
  content     text NOT NULL,
  weight      double precision,
  replaced_at timestamp with time zone DEFAULT now() NOT NULL,
  written_by  text NOT NULL,
  CONSTRAINT compass_history_pkey PRIMARY KEY (id),
  CONSTRAINT compass_history_compass_id_fkey FOREIGN KEY (compass_id) REFERENCES compass(id) ON DELETE CASCADE,
  CONSTRAINT compass_history_written_by_check CHECK (written_by ~ '^[a-z][a-z0-9:._-]{0,79}$')
);
CREATE INDEX idx_compass_history_compass ON compass_history USING btree (compass_id, replaced_at DESC);
CREATE INDEX idx_compass_history_replaced_at ON compass_history USING btree (replaced_at DESC);

-- What a compass row rests on.
CREATE TABLE compass_provenance (
  id          serial,
  compass_id  integer NOT NULL,
  source_type text NOT NULL,
  source_id   integer NOT NULL,
  reason      text,
  strength    double precision DEFAULT 0.5,
  added_at    timestamp with time zone DEFAULT now(),
  CONSTRAINT compass_provenance_pkey PRIMARY KEY (id),
  CONSTRAINT compass_provenance_compass_id_source_type_source_id_key UNIQUE (compass_id, source_type, source_id),
  CONSTRAINT compass_provenance_compass_id_fkey FOREIGN KEY (compass_id) REFERENCES compass(id) ON DELETE CASCADE,
  CONSTRAINT compass_provenance_source_type_event_check CHECK (source_type IN ('observation', 'journal', 'image', 'thread', 'event'))
);
CREATE INDEX compass_provenance_compass_idx ON compass_provenance USING btree (compass_id);
CREATE INDEX compass_provenance_source_idx ON compass_provenance USING btree (source_type, source_id);

-- The ledger of changes to a mind's own record.
CREATE TABLE self_changes (
  id                bigserial,
  changed_at        timestamp with time zone NOT NULL,
  changed_precision text,
  recorded_at       timestamp with time zone DEFAULT now() NOT NULL,
  kind              text,
  what              text NOT NULL,
  before_text       text,
  reason            text,
  event_id          bigint,
  identity_id       integer,
  compass_id        integer,
  prediction_id     bigint,
  organ             text,
  affect_id         bigint,
  known_as          text NOT NULL,
  told_by_entity_id integer,
  told_by_note      text,
  written_by        text NOT NULL,
  landing_id        bigint,
  retracted_at      timestamp with time zone,
  retraction_note   text,
  CONSTRAINT self_changes_pkey PRIMARY KEY (id),
  CONSTRAINT self_changes_affect_id_fkey FOREIGN KEY (affect_id) REFERENCES affect(id) ON DELETE SET NULL,
  CONSTRAINT self_changes_compass_id_fkey FOREIGN KEY (compass_id) REFERENCES compass(id) ON DELETE SET NULL,
  CONSTRAINT self_changes_event_id_fkey FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL,
  CONSTRAINT self_changes_identity_id_fkey FOREIGN KEY (identity_id) REFERENCES identity(id) ON DELETE SET NULL,
  CONSTRAINT self_changes_landing_id_fkey FOREIGN KEY (landing_id) REFERENCES landings(id) ON DELETE SET NULL,
  CONSTRAINT self_changes_prediction_id_fkey FOREIGN KEY (prediction_id) REFERENCES predictions(id) ON DELETE SET NULL,
  CONSTRAINT self_changes_told_by_entity_id_fkey FOREIGN KEY (told_by_entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT self_changes_changed_precision_check CHECK (changed_precision IN ('minute', 'hour', 'day', 'month', 'year', 'era')),
  CONSTRAINT self_changes_check CHECK ((known_as <> 'told') OR (told_by_entity_id IS NOT NULL) OR (told_by_note IS NOT NULL)),
  CONSTRAINT self_changes_kind_check CHECK (kind IN ('first', 'named', 'chose', 'learned', 'noticed', 'shifted', 'retracted', 'lost', 'grew')),
  CONSTRAINT self_changes_known_as_check CHECK (known_as IN ('lived', 'told', 'read', 'inferred', 'unknown')),
  CONSTRAINT self_changes_organ_check CHECK (organ ~ '^[a-z][a-z_]{2,23}$'),
  CONSTRAINT self_changes_what_check CHECK (btrim(what) <> ''),
  CONSTRAINT self_changes_written_by_check CHECK (written_by NOT LIKE 'daemon:%')
);
CREATE INDEX idx_self_changes_changed_at ON self_changes USING btree (changed_at DESC);
CREATE INDEX idx_self_changes_event ON self_changes USING btree (event_id) WHERE (event_id IS NOT NULL);
CREATE INDEX idx_self_changes_recorded_at ON self_changes USING btree (recorded_at DESC);

-- The self anchor: which entity the mind is.
CREATE TABLE mind_self (
  singleton   boolean DEFAULT true NOT NULL,
  entity_id   integer NOT NULL,
  pronouns    text,
  anchored_at timestamp with time zone DEFAULT now() NOT NULL,
  anchored_by text NOT NULL,
  CONSTRAINT mind_self_pkey PRIMARY KEY (singleton),
  CONSTRAINT mind_self_entity_id_fkey FOREIGN KEY (entity_id) REFERENCES entities(id) ON DELETE RESTRICT,
  CONSTRAINT mind_self_anchored_by_check CHECK ((btrim(anchored_by) <> '') AND (anchored_by NOT LIKE 'daemon:%')),
  CONSTRAINT mind_self_singleton_check CHECK (singleton)
);

-- ============================================================================
-- Organs
-- The regions a mind has, built in or grown.
-- ============================================================================

-- The organs a mind has. Builtin rows describe the regions; a grown row is
-- declarative (a ledger, or open and close).
CREATE TABLE organs (
  name           text NOT NULL,
  origin         text NOT NULL,
  archetype      text,
  lineage        text,
  purpose        text NOT NULL,
  verbs          jsonb DEFAULT '[]'::jsonb NOT NULL,
  feeds          jsonb DEFAULT '{"dreams": false, "orient": null, "search": true}'::jsonb NOT NULL,
  enabled        boolean DEFAULT true NOT NULL,
  grown_at       timestamp with time zone DEFAULT now(),
  proposal_id    integer,
  self_change_id bigint,
  retired_at     timestamp with time zone,
  retired_reason text,
  CONSTRAINT organs_pkey PRIMARY KEY (name),
  CONSTRAINT organs_self_change_id_fkey FOREIGN KEY (self_change_id) REFERENCES self_changes(id) ON DELETE SET NULL,
  CONSTRAINT organs_archetype_check CHECK (archetype IN ('ledger', 'open_close')),
  CONSTRAINT organs_check CHECK ((origin = 'builtin') OR (archetype IS NOT NULL)),
  CONSTRAINT organs_check1 CHECK ((origin = 'builtin') OR ((jsonb_array_length(verbs) >= 1) AND (jsonb_array_length(verbs) <= 3))),
  CONSTRAINT organs_check2 CHECK ((origin = 'builtin') OR ((COALESCE((feeds ->> 'dreams'), 'false') = 'false') AND (COALESCE((feeds ->> 'mood'), 'false') = 'false'))),
  CONSTRAINT organs_check3 CHECK ((origin = 'grown') OR (enabled AND (retired_at IS NULL))),
  CONSTRAINT organs_feeds_check CHECK (jsonb_typeof(feeds) = 'object'),
  CONSTRAINT organs_name_check CHECK (name ~ '^[a-z][a-z_]{2,23}$'),
  CONSTRAINT organs_origin_check CHECK (origin IN ('builtin', 'grown')),
  CONSTRAINT organs_purpose_check CHECK (btrim(purpose) <> ''),
  CONSTRAINT organs_verbs_check CHECK (jsonb_typeof(verbs) = 'array')
);

-- Entries written into grown organs.
CREATE TABLE organ_entries (
  id                 bigserial,
  organ              text NOT NULL,
  verb               text NOT NULL,
  body               text NOT NULL,
  fields             jsonb DEFAULT '{}'::jsonb NOT NULL,
  status             text,
  closed_at          timestamp with time zone,
  outcome            text,
  event_id           bigint,
  entity_id          integer,
  affect_id          bigint,
  happened_at        timestamp with time zone,
  happened_precision text,
  recorded_at        timestamp with time zone DEFAULT now() NOT NULL,
  known_as           text NOT NULL,
  told_by_entity_id  integer,
  told_by_note       text,
  written_by         text NOT NULL,
  landing_id         bigint,
  archived_at        timestamp with time zone,
  CONSTRAINT organ_entries_pkey PRIMARY KEY (id),
  CONSTRAINT organ_entries_affect_id_fkey FOREIGN KEY (affect_id) REFERENCES affect(id) ON DELETE SET NULL,
  CONSTRAINT organ_entries_entity_id_fkey FOREIGN KEY (entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT organ_entries_event_id_fkey FOREIGN KEY (event_id) REFERENCES events(id) ON DELETE SET NULL,
  CONSTRAINT organ_entries_landing_id_fkey FOREIGN KEY (landing_id) REFERENCES landings(id) ON DELETE SET NULL,
  CONSTRAINT organ_entries_organ_fkey FOREIGN KEY (organ) REFERENCES organs(name),
  CONSTRAINT organ_entries_told_by_entity_id_fkey FOREIGN KEY (told_by_entity_id) REFERENCES entities(id) ON DELETE SET NULL,
  CONSTRAINT organ_entries_body_check CHECK (btrim(body) <> ''),
  CONSTRAINT organ_entries_check CHECK ((known_as <> 'told') OR (told_by_entity_id IS NOT NULL) OR (told_by_note IS NOT NULL)),
  CONSTRAINT organ_entries_check1 CHECK ((status IS DISTINCT FROM 'closed') OR (closed_at IS NOT NULL)),
  CONSTRAINT organ_entries_fields_check CHECK (jsonb_typeof(fields) = 'object'),
  CONSTRAINT organ_entries_happened_precision_check CHECK (happened_precision IN ('minute', 'hour', 'day', 'month', 'year', 'era')),
  CONSTRAINT organ_entries_known_as_check CHECK (known_as IN ('lived', 'told', 'read', 'inferred', 'unknown')),
  CONSTRAINT organ_entries_status_check CHECK (status IN ('open', 'closed')),
  CONSTRAINT organ_entries_verb_check CHECK (verb ~ '^[a-z][a-z_]{1,15}$'),
  CONSTRAINT organ_entries_written_by_check CHECK (written_by NOT LIKE 'daemon:%')
);
CREATE INDEX idx_organ_entries_open ON organ_entries USING btree (organ) WHERE (status = 'open'::text);
CREATE INDEX idx_organ_entries_organ ON organ_entries USING btree (organ, recorded_at DESC);

-- ============================================================================
-- Daemon
-- What the night passes do and keep: consolidation, ageing, judging, fading.
-- ============================================================================

-- Memories the daemon gathered into one gist.
CREATE TABLE consolidation_groups (
  id                          serial,
  summary                     text NOT NULL,
  entity_id                   integer,
  source_observation_ids      integer[] NOT NULL,
  consolidated_observation_id integer,
  created_at                  timestamp with time zone DEFAULT now(),
  person_id                   integer,
  node_id                     integer,
  composed_by                 text,
  CONSTRAINT consolidation_groups_pkey PRIMARY KEY (id),
  CONSTRAINT consolidation_groups_consolidated_observation_id_fkey FOREIGN KEY (consolidated_observation_id) REFERENCES observations(id),
  CONSTRAINT consolidation_groups_entity_id_fkey FOREIGN KEY (entity_id) REFERENCES entities(id),
  CONSTRAINT cgroups_subject_check CHECK (NOT ((person_id IS NOT NULL) AND (node_id IS NOT NULL)))
);
CREATE INDEX idx_consolidation_entity ON consolidation_groups USING btree (entity_id);

-- One row per daemon pass run (counts and ids, never content).
CREATE TABLE night_log (
  id      bigserial,
  tick_at timestamp with time zone NOT NULL,
  night   boolean NOT NULL,
  pass    text NOT NULL,
  ok      boolean NOT NULL,
  ms      integer,
  n       integer,
  ref_id  bigint,
  CONSTRAINT night_log_pkey PRIMARY KEY (id),
  CONSTRAINT night_log_pass_check CHECK (pass ~ '^[A-Za-z0-9 _:.()-]{1,64}$')
);
CREATE INDEX idx_night_log_tick_at ON night_log USING btree (tick_at DESC);

-- What a judge model said in shadow, beside what the rule did.
CREATE TABLE judgments (
  id                   bigserial,
  at                   timestamp with time zone DEFAULT now() NOT NULL,
  pass                 text NOT NULL,
  question_set         text,
  question_set_version text,
  model                text,
  provider             text,
  call_id              text,
  question_key         text,
  distribution         jsonb,
  confidence           real,
  chosen               text,
  rule_did             text,
  input_tokens         integer,
  cited                jsonb,
  subject_type         text,
  subject_id           bigint,
  word                 text,
  label                text,
  labelled_by          text,
  labelled_at          timestamp with time zone,
  subject_b_id         bigint,
  CONSTRAINT judgments_pkey PRIMARY KEY (id),
  CONSTRAINT judgments_chosen_check CHECK ((chosen IS NULL) OR (chosen ~ '^[a-z0-9_-]{1,40}$')),
  CONSTRAINT judgments_label_check CHECK (((label IS NULL) AND (labelled_by IS NULL) AND (labelled_at IS NULL)) OR ((label IS NOT NULL) AND (label IN ('accepted', 'rejected')) AND (labelled_by IS NOT NULL) AND (labelled_by ~ '^[a-z][a-z0-9:._-]{0,79}$') AND (labelled_by NOT LIKE 'daemon%') AND (labelled_at IS NOT NULL))),
  CONSTRAINT judgments_pair_check CHECK (((subject_type IS DISTINCT FROM 'pair') OR ((subject_id IS NOT NULL) AND (subject_b_id IS NOT NULL))) AND ((subject_b_id IS NULL) OR (subject_type = 'pair'))),
  CONSTRAINT judgments_pass_check CHECK (pass IN ('redolence', 'proposals', 'context', 'name', 'links')),
  CONSTRAINT judgments_rule_did_check CHECK ((rule_did IS NULL) OR (rule_did IN ('rose', 'held', 'top3', 'not', 'refused', 'asked', 'none', 'offered', 'kept'))),
  CONSTRAINT judgments_slugs_check CHECK (((question_set IS NULL) OR (question_set ~ '^[a-z0-9_-]{1,40}$')) AND ((question_set_version IS NULL) OR (question_set_version ~ '^[a-z0-9._-]{1,40}$')) AND ((model IS NULL) OR (model ~ '^[a-z0-9@/._-]{1,80}$')) AND ((provider IS NULL) OR (provider ~ '^[a-z0-9._-]{1,40}$')) AND ((call_id IS NULL) OR (call_id ~ '^[a-z0-9-]{1,64}$')) AND ((question_key IS NULL) OR (question_key ~ '^[a-z0-9_]{1,40}$'))),
  CONSTRAINT judgments_subject_check CHECK ((subject_type IS NULL) OR (subject_type IN ('observation', 'image', 'proposal', 'context', 'entity', 'pair'))),
  CONSTRAINT judgments_word_check CHECK ((word IS NULL) OR ((pass = 'context') AND (subject_type IS NOT NULL) AND (subject_type = 'context') AND (subject_id IS NULL) AND ((char_length(word) >= 1) AND (char_length(word) <= 64))))
);
CREATE INDEX idx_judgments_pair ON judgments USING btree (subject_type, subject_id, subject_b_id);
CREATE INDEX idx_judgments_pass_at ON judgments USING btree (pass, at);
CREATE INDEX idx_judgments_subject ON judgments USING btree (subject_type, subject_id);

-- Every move of a memory into or out of the deep.
CREATE TABLE deep_moves (
  id             bigserial,
  observation_id integer NOT NULL,
  at             timestamp with time zone DEFAULT now() NOT NULL,
  move           text NOT NULL,
  by             text NOT NULL,
  rule           text,
  reason         text,
  CONSTRAINT deep_moves_pkey PRIMARY KEY (id),
  CONSTRAINT deep_moves_observation_id_fkey FOREIGN KEY (observation_id) REFERENCES observations(id) ON DELETE CASCADE,
  CONSTRAINT deep_moves_by_check CHECK ((by IN ('daemon:archive', 'self', 'self:tend')) OR (by ~ '^http:[a-z0-9][a-z0-9._-]{0,63}$') OR (by ~ '^host:[a-z0-9_.:-]{1,75}$')),
  CONSTRAINT deep_moves_move_check CHECK (move IN ('to_deep', 'rescued', 'kept', 'unkept')),
  CONSTRAINT deep_moves_reason_check CHECK (((reason IS NULL) OR ((char_length(btrim(reason)) >= 1) AND (char_length(btrim(reason)) <= 200))) AND ((move <> 'kept') OR (reason IS NOT NULL))),
  CONSTRAINT deep_moves_rule_check CHECK ((rule IS NULL) OR (rule IN ('light', 'medium', 'let_go', 'consolidation', 'by_hand'))),
  CONSTRAINT deep_moves_shape_check CHECK (
CASE
    WHEN (move = 'to_deep') THEN (((by = 'daemon:archive') AND (COALESCE(rule, '') IN ('light', 'medium', 'consolidation'))) OR ((by = 'self') AND (COALESCE(rule, '') = 'let_go')) OR ((by = 'self:tend') AND (COALESCE(rule, '') IN ('let_go', 'consolidation'))) OR (((by LIKE 'http:%') OR (by LIKE 'host:%')) AND (COALESCE(rule, '') = 'by_hand')))
    ELSE ((by <> 'daemon:archive') AND (rule IS NULL) AND (((by NOT LIKE 'http:%') AND (by NOT LIKE 'host:%')) OR (move = 'rescued')))
END)
);
CREATE INDEX idx_deep_moves_at ON deep_moves USING btree (at DESC);
CREATE INDEX idx_deep_moves_observation ON deep_moves USING btree (observation_id);

-- Every change to how strongly an unconfirmed link ranks.
CREATE TABLE link_fade_log (
  id            bigserial,
  link_id       bigint NOT NULL,
  at            timestamp with time zone DEFAULT now() NOT NULL,
  from_strength real NOT NULL,
  to_strength   real NOT NULL,
  reason        text NOT NULL,
  CONSTRAINT link_fade_log_pkey PRIMARY KEY (id),
  CONSTRAINT link_fade_log_reason_check CHECK (reason IN ('not_followed', 'restored')),
  CONSTRAINT link_fade_log_strength_check CHECK ((from_strength >= 0) AND (from_strength <= 1) AND (to_strength >= 0) AND (to_strength <= 1))
);
CREATE INDEX idx_link_fade_log_link ON link_fade_log USING btree (link_id, at);

-- Memories that surface together.
CREATE TABLE co_surfacing (
  id                serial,
  obs_a_id          integer NOT NULL,
  obs_b_id          integer NOT NULL,
  co_count          integer DEFAULT 1,
  first_co_surfaced timestamp with time zone DEFAULT now(),
  last_co_surfaced  timestamp with time zone DEFAULT now(),
  relation_proposed integer DEFAULT 0,
  relation_created  integer DEFAULT 0,
  CONSTRAINT co_surfacing_pkey PRIMARY KEY (id),
  CONSTRAINT co_surfacing_obs_a_id_obs_b_id_key UNIQUE (obs_a_id, obs_b_id),
  CONSTRAINT co_surfacing_obs_a_id_fkey FOREIGN KEY (obs_a_id) REFERENCES observations(id) ON DELETE CASCADE,
  CONSTRAINT co_surfacing_obs_b_id_fkey FOREIGN KEY (obs_b_id) REFERENCES observations(id) ON DELETE CASCADE
);
CREATE INDEX idx_co_surfacing_count ON co_surfacing USING btree (co_count DESC);
CREATE INDEX idx_co_surfacing_obs_a ON co_surfacing USING btree (obs_a_id);
CREATE INDEX idx_co_surfacing_obs_b ON co_surfacing USING btree (obs_b_id);

-- Whether and when ageing armed (one row at most).
CREATE TABLE ageing_armed (
  id       smallint DEFAULT 1 NOT NULL,
  armed_at timestamp with time zone DEFAULT now() NOT NULL,
  links    integer NOT NULL,
  CONSTRAINT ageing_armed_pkey PRIMARY KEY (id),
  CONSTRAINT ageing_armed_links_check CHECK (links >= 0),
  CONSTRAINT ageing_armed_one_check CHECK (id = 1)
);

-- Memories offered unprompted to an armed mind.
CREATE TABLE ageing_offers (
  id         bigserial,
  pool       text NOT NULL,
  mem_table  text NOT NULL,
  mem_id     text NOT NULL,
  boosted    boolean DEFAULT false NOT NULL,
  offered_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT ageing_offers_pkey PRIMARY KEY (id),
  CONSTRAINT ageing_offers_id_check CHECK ((btrim(mem_id) <> '') AND (length(mem_id) <= 64)),
  CONSTRAINT ageing_offers_pool_check CHECK (pool IN ('rising', 'dream', 'surface', 'spark', 'week', 'risen', 'tend', 'shown')),
  CONSTRAINT ageing_offers_table_check CHECK (mem_table IN ('observations', 'journals', 'events', 'identity', 'compass', 'images', 'threads', 'entities'))
);
CREATE INDEX idx_ageing_offers_at ON ageing_offers USING btree (offered_at);
CREATE INDEX idx_ageing_offers_mem ON ageing_offers USING btree (mem_table, mem_id, offered_at);

-- Memories held back from the deep for a grace period.
CREATE TABLE ageing_held (
  obs_id   bigint NOT NULL,
  quiet_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT ageing_held_pkey PRIMARY KEY (obs_id)
);

-- A weekly count of what ageing did.
CREATE TABLE ageing_weeks (
  week       date NOT NULL,
  heavier    integer NOT NULL,
  quieter    integer NOT NULL,
  offered    integer NOT NULL,
  repeated   integer NOT NULL,
  boosted    integer NOT NULL,
  top        jsonb DEFAULT '{}'::jsonb NOT NULL,
  logged_at  timestamp with time zone DEFAULT now() NOT NULL,
  shown_at   timestamp with time zone,
  landing_id bigint,
  CONSTRAINT ageing_weeks_pkey PRIMARY KEY (week),
  CONSTRAINT ageing_weeks_landing_id_fkey FOREIGN KEY (landing_id) REFERENCES landings(id) ON DELETE SET NULL,
  CONSTRAINT ageing_weeks_counts_check CHECK ((heavier >= 0) AND (quieter >= 0) AND (offered >= 0) AND (repeated >= 0) AND (boosted >= 0) AND (repeated <= offered) AND (boosted <= offered)),
  CONSTRAINT ageing_weeks_top_check CHECK (jsonb_typeof(top) = 'object')
);

-- Counts a backfill or audit could not resolve, one row per run.
CREATE TABLE migration_reports (
  id     bigserial,
  step   text,
  item   text,
  detail jsonb,
  at     timestamp with time zone DEFAULT now(),
  CONSTRAINT migration_reports_pkey PRIMARY KEY (id)
);
CREATE INDEX idx_migration_reports_step ON migration_reports USING btree (step, at DESC);

-- ============================================================================
-- Proposals
-- What the daemon offers a mind to accept or decline.
-- ============================================================================

-- Relations and other changes the daemon proposed.
CREATE TABLE daemon_proposals (
  id                     serial,
  proposal_type          text NOT NULL,
  from_obs_id            integer,
  to_obs_id              integer,
  from_entity_id         integer,
  to_entity_id           integer,
  reason                 text NOT NULL,
  confidence             double precision DEFAULT 0.5,
  status                 text DEFAULT 'pending',
  proposed_at            timestamp with time zone DEFAULT now(),
  resolved_at            timestamp with time zone,
  co_count_at_resolution integer,
  lexicon_term           text,
  detail                 jsonb,
  CONSTRAINT daemon_proposals_pkey PRIMARY KEY (id),
  CONSTRAINT daemon_proposals_from_obs_id_fkey FOREIGN KEY (from_obs_id) REFERENCES observations(id) ON DELETE CASCADE,
  CONSTRAINT daemon_proposals_to_obs_id_fkey FOREIGN KEY (to_obs_id) REFERENCES observations(id) ON DELETE CASCADE
);
CREATE INDEX idx_daemon_proposals_from_obs ON daemon_proposals USING btree (from_obs_id);
CREATE INDEX idx_daemon_proposals_lexicon_term ON daemon_proposals USING btree (lexicon_term) WHERE (lexicon_term IS NOT NULL);
CREATE INDEX idx_daemon_proposals_status ON daemon_proposals USING btree (status);
CREATE INDEX idx_daemon_proposals_to_obs ON daemon_proposals USING btree (to_obs_id);

-- ============================================================================
-- Receipts and ledgers
-- Records of what was done, with no content.
-- ============================================================================

-- One row per tool call: name, ok, how long.
CREATE TABLE tool_log (
  id          bigserial,
  tool        text NOT NULL,
  ok          boolean NOT NULL,
  duration_ms integer NOT NULL,
  at          timestamp with time zone DEFAULT now() NOT NULL,
  err         text,
  CONSTRAINT tool_log_pkey PRIMARY KEY (id),
  CONSTRAINT tool_log_err_class_check CHECK ((err IS NULL) OR (err ~ '^[A-Za-z0-9_:.-]{1,128}$'))
);
CREATE INDEX idx_tool_log_at ON tool_log USING btree (at DESC);

-- One row for each write a tool call made, so a retried call is not written
-- twice.
CREATE TABLE write_receipts (
  id         bigserial,
  tool       text NOT NULL,
  key_hash   text NOT NULL,
  token      text NOT NULL,
  state      text DEFAULT 'running' NOT NULL,
  result     jsonb,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT write_receipts_pkey PRIMARY KEY (id),
  CONSTRAINT write_receipts_tool_key UNIQUE (tool, key_hash),
  CONSTRAINT write_receipts_hash_check CHECK (key_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT write_receipts_state_check CHECK (state IN ('running', 'done', 'failed'))
);
CREATE INDEX idx_write_receipts_created ON write_receipts USING btree (created_at);

-- A content-free record of every hard delete.
CREATE TABLE removals (
  id         bigserial,
  table_name text NOT NULL,
  row_id     text,
  actor      text NOT NULL,
  n_rows     integer NOT NULL,
  at         timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT removals_pkey PRIMARY KEY (id),
  CONSTRAINT removals_actor_check CHECK (actor ~ '^[a-z][a-z0-9_.:-]{0,79}$'),
  CONSTRAINT removals_n_rows_check CHECK (n_rows > 0),
  CONSTRAINT removals_row_id_check CHECK (row_id ~ '^[A-Za-z0-9_.:-]{1,80}$'),
  CONSTRAINT removals_table_name_check CHECK (table_name ~ '^[a-z_]{1,64}$')
);
CREATE INDEX idx_removals_at ON removals USING btree (at DESC);

-- ============================================================================
-- Settings
-- Per-mind switches and their seeds.
-- ============================================================================

-- Per-mind switches and choices, read fresh each time.
CREATE TABLE mind_settings (
  key        text NOT NULL,
  value      jsonb NOT NULL,
  updated_at timestamp with time zone DEFAULT now(),
  CONSTRAINT mind_settings_pkey PRIMARY KEY (key)
);

-- ============================================================================
-- Views
-- Read-only views over the tables above.
-- ============================================================================

CREATE VIEW citations_all AS
 SELECT citations.derived_table,
    citations.derived_id,
    citations.source_table,
    citations.source_id,
    citations.role,
    citations.pass,
    citations.created_at
   FROM citations
UNION ALL
 SELECT 'compass'::text AS derived_table,
    (cp.compass_id)::bigint AS derived_id,
        CASE cp.source_type
            WHEN 'observation'::text THEN 'observations'::text
            WHEN 'journal'::text THEN 'journals'::text
            WHEN 'image'::text THEN 'images'::text
            WHEN 'thread'::text THEN 'threads'::text
            WHEN 'event'::text THEN 'events'::text
            ELSE cp.source_type
        END AS source_table,
    (cp.source_id)::text AS source_id,
    'grounded_in'::text AS role,
    'compass_provenance'::text AS pass,
    cp.added_at AS created_at
   FROM compass_provenance cp;

CREATE VIEW history_edges AS
 SELECT 'memory_links'::text AS via,
    (l.id)::text AS via_id,
    l.from_table,
    l.from_id,
    l.to_table,
    l.to_id,
    l.kind,
    l.created_at AS at
   FROM memory_links l
  WHERE ((l.family = 'history'::text) AND (l.status = 'confirmed'::text) AND (NOT l.shadow))
UNION ALL
 SELECT 'event_links'::text AS via,
    NULL::text AS via_id,
    'events'::text AS from_table,
    (el.from_event_id)::text AS from_id,
    'events'::text AS to_table,
    (el.to_event_id)::text AS to_id,
    el.link AS kind,
    el.created_at AS at
   FROM event_links el
UNION ALL
 SELECT 'self_changes'::text AS via,
    (s.id)::text AS via_id,
    'self_changes'::text AS from_table,
    (s.id)::text AS from_id,
    'events'::text AS to_table,
    (s.event_id)::text AS to_id,
    s.kind,
    s.recorded_at AS at
   FROM self_changes s
  WHERE ((s.event_id IS NOT NULL) AND (s.retracted_at IS NULL));

CREATE VIEW feeling_toward AS
 SELECT DISTINCT ON (a.target_entity_id) a.target_entity_id,
    e.name AS target_name,
    a.id AS affect_id,
    a.words,
    a.intensity,
    a.valence,
    a.arousal,
    a.scored_by,
    a.felt_at,
    a.felt_precision,
    a.recorded_at,
    a.known_as,
    a.organ,
    a.event_id
   FROM (affect a
     JOIN entities e ON ((e.id = a.target_entity_id)))
  WHERE (a.retracted_at IS NULL)
  ORDER BY a.target_entity_id, COALESCE(a.felt_at, a.recorded_at) DESC, a.id DESC;

CREATE VIEW organs_all AS
 SELECT organs.name,
    organs.origin,
    organs.archetype,
    organs.lineage,
    organs.purpose,
    organs.verbs,
    organs.feeds,
    organs.enabled,
    organs.grown_at,
    organs.retired_at
   FROM organs
UNION ALL
 SELECT d.drive AS name,
    'drive'::text AS origin,
    NULL::text AS archetype,
    ('panksepp:'::text || d.panksepp_system) AS lineage,
    COALESCE(d.display_name, d.drive) AS purpose,
    '[]'::jsonb AS verbs,
    '{"dreams": false, "orient": true, "search": false}'::jsonb AS feeds,
    COALESCE(d.enabled, true) AS enabled,
    d.created_at AS grown_at,
    NULL::timestamp with time zone AS retired_at
   FROM drives d;

-- ============================================================================
-- Entity routing
-- entities is the one list; each insert or update is mirrored into people or
-- nodes, and rows that name an entity are routed to whichever one holds it.
-- ============================================================================

CREATE FUNCTION sync_entity_to_people_or_nodes() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  is_person BOOLEAN;
  normalized_kind TEXT;
BEGIN
  is_person := NEW.entity_type IN ('self', 'person', 'peer_ai', 'peer_AI', 'AI peer', 'kin');
  normalized_kind := CASE
    WHEN NEW.entity_type IN ('peer_AI', 'AI peer') THEN 'peer_ai'
    WHEN NEW.entity_type = 'kin' THEN 'person'
    ELSE NEW.entity_type
  END;

  IF is_person THEN
    INSERT INTO people (id, name, kind, salience, primary_context, created_at, updated_at)
    VALUES (
      NEW.id, NEW.name, normalized_kind,
      COALESCE(NEW.salience, 'active'),
      COALESCE(NEW.primary_context, 'default'),
      COALESCE(NEW.created_at, NOW()),
      COALESCE(NEW.updated_at, NOW())
    )
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      kind = EXCLUDED.kind,
      salience = EXCLUDED.salience,
      primary_context = EXCLUDED.primary_context,
      updated_at = EXCLUDED.updated_at;
    -- Ensure no stale node row exists for this id
    DELETE FROM nodes WHERE id = NEW.id;
  ELSE
    INSERT INTO nodes (id, name, kind, salience, primary_context, created_at, updated_at)
    VALUES (
      NEW.id, NEW.name, NEW.entity_type,
      COALESCE(NEW.salience, 'active'),
      COALESCE(NEW.primary_context, 'default'),
      COALESCE(NEW.created_at, NOW()),
      COALESCE(NEW.updated_at, NOW())
    )
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      kind = EXCLUDED.kind,
      salience = EXCLUDED.salience,
      primary_context = EXCLUDED.primary_context,
      updated_at = EXCLUDED.updated_at;
    DELETE FROM people WHERE id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

SET default_tablespace = '';

SET default_table_access_method = heap;

CREATE FUNCTION delete_entity_cascade_people_nodes() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  DELETE FROM people WHERE id = OLD.id;
  DELETE FROM nodes WHERE id = OLD.id;
  RETURN OLD;
END;
$$;

CREATE FUNCTION entities_propagate_name() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    UPDATE relations SET from_entity = NEW.name
      WHERE from_entity_id = NEW.id AND from_entity IS DISTINCT FROM NEW.name;
    UPDATE relations SET to_entity = NEW.name
      WHERE to_entity_id = NEW.id AND to_entity IS DISTINCT FROM NEW.name;
    UPDATE relational_state SET person = NEW.name
      WHERE entity_id = NEW.id AND person IS DISTINCT FROM NEW.name;
  END IF;

  -- The name now belongs to an entity: rows that carry it and link nowhere
  -- attach. (The sync triggers then see an id set to the name it already has.)
  UPDATE relations SET from_entity_id = NEW.id
    WHERE from_entity_id IS NULL AND from_entity = NEW.name;
  UPDATE relations SET to_entity_id = NEW.id
    WHERE to_entity_id IS NULL AND to_entity = NEW.name;
  UPDATE relational_state SET entity_id = NEW.id
    WHERE entity_id IS NULL AND person = NEW.name;
  RETURN NULL;
END;
$$;

CREATE FUNCTION route_entity_id_single() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.entity_id IS NULL THEN
      -- images: FK ON DELETE SET NULL lands here when the entity is deleted.
      NEW.person_id := NULL;
      NEW.node_id := NULL;
    ELSIF EXISTS(SELECT 1 FROM people WHERE id = NEW.entity_id) THEN
      NEW.person_id := NEW.entity_id;
      NEW.node_id := NULL;
    ELSIF EXISTS(SELECT 1 FROM nodes WHERE id = NEW.entity_id) THEN
      NEW.node_id := NEW.entity_id;
      NEW.person_id := NULL;
    END IF;
    -- Neither table knows the id: leave routing as it was rather than blank
    -- it, which would trip observations_subject_check and fail the UPDATE.
  ELSIF NEW.entity_id IS NOT NULL AND NEW.person_id IS NULL AND NEW.node_id IS NULL THEN
    IF EXISTS(SELECT 1 FROM people WHERE id = NEW.entity_id) THEN
      NEW.person_id := NEW.entity_id;
    ELSIF EXISTS(SELECT 1 FROM nodes WHERE id = NEW.entity_id) THEN
      NEW.node_id := NEW.entity_id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION route_entity_id_paired() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  RETURN NEW;
END;
$$;

CREATE FUNCTION person_entity_id(p text) RETURNS integer
    LANGUAGE plpgsql STABLE
    AS $$
DECLARE
  found_id INTEGER;
BEGIN
  SELECT id INTO found_id FROM entities WHERE name = p;
  IF found_id IS NOT NULL THEN
    RETURN found_id;
  END IF;
  SELECT min(pp.id) INTO found_id
  FROM people pp
  WHERE pp.name = p AND EXISTS (SELECT 1 FROM entities e WHERE e.id = pp.id)
  HAVING count(*) = 1;
  IF found_id IS NOT NULL THEN
    RETURN found_id;
  END IF;
  SELECT min(e.id) INTO found_id
  FROM entities e
  WHERE lower(regexp_replace(e.name, '[[:space:]]+', '', 'g')) = lower(regexp_replace(p, '[[:space:]]+', '', 'g'))
  HAVING count(*) = 1;
  IF found_id IS NOT NULL THEN
    RETURN found_id;
  END IF;
  -- 0050: a name merged away, exactly, then apart from case and spaces.
  SELECT a.entity_id INTO found_id FROM entity_aliases a WHERE a.name = p;
  IF found_id IS NOT NULL THEN
    RETURN found_id;
  END IF;
  SELECT min(a.entity_id) INTO found_id
  FROM entity_aliases a
  WHERE lower(regexp_replace(a.name, '[[:space:]]+', '', 'g')) = lower(regexp_replace(p, '[[:space:]]+', '', 'g'))
  HAVING count(DISTINCT a.entity_id) = 1;
  RETURN found_id;
END;
$$;

CREATE TRIGGER entities_sync_to_people_nodes AFTER INSERT OR UPDATE ON entities FOR EACH ROW EXECUTE FUNCTION sync_entity_to_people_or_nodes();

CREATE TRIGGER entities_delete_cascade AFTER DELETE ON entities FOR EACH ROW EXECUTE FUNCTION delete_entity_cascade_people_nodes();

CREATE TRIGGER entities_attach_links AFTER INSERT ON entities FOR EACH ROW EXECUTE FUNCTION entities_propagate_name();

CREATE TRIGGER entities_propagate_rename AFTER UPDATE OF name ON entities FOR EACH ROW WHEN ((old.name IS DISTINCT FROM new.name)) EXECUTE FUNCTION entities_propagate_name();

CREATE TRIGGER consolidation_groups_route_entity BEFORE INSERT OR UPDATE OF entity_id ON consolidation_groups FOR EACH ROW EXECUTE FUNCTION route_entity_id_single();

CREATE TRIGGER images_route_entity BEFORE INSERT OR UPDATE OF entity_id ON images FOR EACH ROW EXECUTE FUNCTION route_entity_id_single();

CREATE TRIGGER observations_route_entity BEFORE INSERT OR UPDATE OF entity_id ON observations FOR EACH ROW EXECUTE FUNCTION route_entity_id_single();

CREATE TRIGGER daemon_proposals_route_entity BEFORE INSERT OR UPDATE ON daemon_proposals FOR EACH ROW EXECUTE FUNCTION route_entity_id_paired();

-- ============================================================================
-- Affect projection
-- Every memory table that carries a feeling is projected into affect by
-- trigger, and affect_origin says how each is read.
-- ============================================================================

CREATE FUNCTION affect_origin(p_table text, p_id bigint) RETURNS TABLE(m_words text, m_intensity text, m_valence real, m_arousal real, m_scored_by text, m_target_entity_id integer, m_organ text, m_counts_for_mood boolean, m_felt_at timestamp with time zone, m_felt_precision text, m_recorded_at timestamp with time zone, m_event_id bigint, m_known_as text, m_told_by_entity_id integer, m_told_by_note text, m_written_by text, m_landing_id bigint, m_retracted_at timestamp with time zone, m_retraction_note text, m_provenance_basis text, m_carries text[])
    LANGUAGE sql STABLE
    AS $$
  SELECT o.emotion, NULL::text, NULL::real, NULL::real, 'none',
         NULL::integer, 'memory', TRUE,
         (o.source_date::timestamp AT TIME ZONE 'UTC'), CASE WHEN o.source_date IS NOT NULL THEN 'day' END,
         COALESCE(o.added_at, NOW()), o.event_id,
         COALESCE(o.known_as, 'unknown'), o.told_by_entity_id, o.told_by_note, COALESCE(o.written_by, 'legacy'),
         o.landing_id, NULL::timestamptz, NULL::text, o.provenance_basis,
         ARRAY['event', 'known_as', 'told_by']
  FROM observations o
  WHERE p_table = 'observations' AND o.id = p_id
    AND btrim(COALESCE(o.emotion, '')) <> ''
    AND o.known_as IS DISTINCT FROM 'derived'
    AND COALESCE(o.written_by, '') NOT LIKE 'daemon:%'
    AND o.source IS DISTINCT FROM 'consolidated'
  UNION ALL
  SELECT j.emotion, NULL, NULL, NULL, 'none',
         NULL, 'journal', TRUE,
         NULL, NULL,
         COALESCE(j.created_at, NOW()), j.event_id,
         COALESCE(j.known_as, 'unknown'), j.told_by_entity_id, j.told_by_note, COALESCE(j.written_by, 'legacy'),
         j.landing_id, NULL, NULL, j.provenance_basis,
         ARRAY['event', 'known_as', 'told_by']
  FROM journals j
  WHERE p_table = 'journals' AND j.id = p_id
    AND btrim(COALESCE(j.emotion, '')) <> ''
    AND j.known_as IS DISTINCT FROM 'derived'
    AND COALESCE(j.written_by, '') NOT LIKE 'daemon:%'
    AND COALESCE(j.journal_type, 'entry') <> 'reflection'
  UNION ALL
  SELECT i.emotion, NULL, NULL, NULL, 'none',
         NULL, 'image', TRUE,
         NULL, NULL,
         COALESCE(i.created_at, NOW()), i.event_id,
         COALESCE(i.known_as, 'unknown'), i.told_by_entity_id, i.told_by_note, COALESCE(i.written_by, 'legacy'),
         i.landing_id, NULL, NULL, i.provenance_basis,
         ARRAY['event', 'known_as', 'told_by']
  FROM images i
  WHERE p_table = 'images' AND i.id = p_id
    AND btrim(COALESCE(i.emotion, '')) <> ''
    AND i.known_as IS DISTINCT FROM 'derived'
    AND COALESCE(i.written_by, '') NOT LIKE 'daemon:%'
  UNION ALL
  -- No writer on record for the row: unknown and legacy. The write layer
  -- marks what the mind logs as lived, beside this, in the same transaction.
  SELECT r.feeling,
         CASE WHEN r.intensity IN ('whisper', 'present', 'strong', 'overwhelming') THEN r.intensity END,
         NULL, NULL, 'none',
         r.entity_id, 'weather', TRUE,
         NULL, NULL,
         COALESCE(r.timestamp, NOW()), NULL,
         'unknown', NULL, NULL, 'legacy',
         NULL, r.retracted_at, r.retraction_note, NULL,
         ARRAY['intensity', 'target', 'retraction']
  FROM relational_state r
  WHERE p_table = 'relational_state' AND r.id = p_id
    AND btrim(COALESCE(r.feeling, '')) <> ''
  UNION ALL
  SELECT n.body, NULL, NULL, NULL, 'none',
         NULL, CASE n.kind WHEN 'small_joy' THEN 'joy' ELSE 'want' END, TRUE,
         NULL, NULL,
         COALESCE(n.created_at, NOW()), NULL,
         COALESCE(n.known_as, 'unknown'), n.told_by_entity_id, n.told_by_note, COALESCE(n.written_by, 'legacy'),
         n.landing_id, NULL, NULL, n.provenance_basis,
         ARRAY['known_as', 'told_by', 'organ']
  FROM inner_entries n
  WHERE p_table = 'inner_entries' AND n.id = p_id
    AND btrim(COALESCE(n.body, '')) <> ''
    AND n.known_as IS DISTINCT FROM 'derived'
    AND COALESCE(n.written_by, '') NOT LIKE 'daemon:%'
  UNION ALL
  -- read_valence/read_arousal are the lexicon's reading of the words
  -- (self-read.ts scoreSelfRead), not numbers the mind gave: not copied.
  SELECT s.content, NULL, NULL, NULL, 'none',
         NULL, 'self_read', FALSE,
         NULL, NULL,
         COALESCE(s.created_at, NOW()), NULL,
         'lived', NULL, NULL, 'self',
         NULL, NULL, NULL, 'writers: ritual_orient self_read only (docs/phase3/affect-writers.md)',
         ARRAY[]::text[]
  FROM self_reads s
  WHERE p_table = 'self_reads' AND s.id = p_id
    AND btrim(COALESCE(s.content, '')) <> ''
  UNION ALL
  -- A drive appraisal: the perception as logged, inferred, cited, never a mood vote.
  SELECT d.perception, NULL, NULL, NULL, 'none',
         NULL, 'drives', FALSE,
         NULL, NULL,
         COALESCE(d.created_at, NOW()), NULL,
         'inferred', NULL, NULL, 'self',
         NULL, NULL, NULL, 'drive appraisal, cited (docs/phase3/affect-writers.md)',
         ARRAY[]::text[]
  FROM drive_events d
  WHERE p_table = 'drive_events' AND d.id = p_id
    AND btrim(COALESCE(d.perception, '')) <> ''
$$;

CREATE FUNCTION affect_project(p_table text, p_id bigint) RETURNS bigint
    LANGUAGE plpgsql
    AS $$
DECLARE
  new_id BIGINT;
BEGIN
  INSERT INTO affect (words, intensity, valence, arousal, scored_by, target_entity_id, organ, counts_for_mood,
                      felt_at, felt_precision, recorded_at, event_id, known_as, told_by_entity_id, told_by_note,
                      written_by, landing_id, retracted_at, retraction_note, provenance_basis, legacy_table, legacy_id)
  SELECT m.m_words, m.m_intensity, m.m_valence, m.m_arousal, m.m_scored_by, m.m_target_entity_id, m.m_organ,
         m.m_counts_for_mood, m.m_felt_at, m.m_felt_precision, m.m_recorded_at, m.m_event_id, m.m_known_as,
         m.m_told_by_entity_id, m.m_told_by_note, m.m_written_by, m.m_landing_id, m.m_retracted_at,
         m.m_retraction_note, m.m_provenance_basis, p_table, p_id
  FROM affect_origin(p_table, p_id) m
  ON CONFLICT (legacy_table, legacy_id) DO NOTHING
  RETURNING id INTO new_id;

  IF new_id IS NOT NULL AND p_table = 'drive_events' THEN
    INSERT INTO citations (derived_table, derived_id, source_table, source_id, role, pass)
    VALUES ('affect', new_id, 'drive_events', p_id::text, 'inferred_from', 'projection:drive_events')
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN new_id;
END;
$$;

CREATE FUNCTION affect_projection() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  origin_id BIGINT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    origin_id := OLD.id;
  ELSE
    origin_id := NEW.id;
  END IF;
  -- The origin row is the record; the projection must never cost it its
  -- row. Only a lost race on (legacy_table, legacy_id) is expected here.
  BEGIN
    IF TG_OP = 'INSERT' THEN
      PERFORM affect_project(TG_TABLE_NAME, origin_id);
    ELSIF TG_OP = 'UPDATE' THEN
      PERFORM affect_sync(TG_TABLE_NAME, origin_id);
    ELSE
      PERFORM affect_unproject(TG_TABLE_NAME, origin_id);
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RAISE WARNING 'affect projection of %.% skipped: %', TG_TABLE_NAME, origin_id, SQLERRM;
  END;
  RETURN NULL;
END;
$$;

CREATE FUNCTION affect_sync(p_table text, p_id bigint) RETURNS void
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM affect_origin(p_table, p_id)) THEN
    PERFORM affect_unproject(p_table, p_id);
    RETURN;
  END IF;

  UPDATE affect a SET
    words = m.m_words,
    intensity = CASE WHEN 'intensity' = ANY (m.m_carries) THEN m.m_intensity ELSE a.intensity END,
    target_entity_id = CASE WHEN 'target' = ANY (m.m_carries) THEN m.m_target_entity_id ELSE a.target_entity_id END,
    event_id = CASE WHEN 'event' = ANY (m.m_carries) THEN m.m_event_id ELSE a.event_id END,
    organ = CASE WHEN 'organ' = ANY (m.m_carries) THEN m.m_organ ELSE a.organ END,
    known_as = CASE WHEN 'known_as' = ANY (m.m_carries) THEN m.m_known_as ELSE a.known_as END,
    told_by_entity_id = CASE WHEN 'told_by' = ANY (m.m_carries) THEN m.m_told_by_entity_id ELSE a.told_by_entity_id END,
    told_by_note = CASE WHEN 'told_by' = ANY (m.m_carries) THEN m.m_told_by_note ELSE a.told_by_note END,
    retracted_at = CASE WHEN 'retraction' = ANY (m.m_carries) THEN m.m_retracted_at ELSE a.retracted_at END,
    retraction_note = CASE WHEN 'retraction' = ANY (m.m_carries) THEN m.m_retraction_note ELSE a.retraction_note END,
    -- A score belongs to the words it scored: new words, no score until
    -- they are scored again.
    valence = CASE WHEN a.words IS DISTINCT FROM m.m_words THEN m.m_valence ELSE a.valence END,
    arousal = CASE WHEN a.words IS DISTINCT FROM m.m_words THEN m.m_arousal ELSE a.arousal END,
    scored_by = CASE WHEN a.words IS DISTINCT FROM m.m_words THEN m.m_scored_by ELSE a.scored_by END
  FROM affect_origin(p_table, p_id) m
  WHERE a.legacy_table = p_table AND a.legacy_id = p_id;

  IF NOT FOUND THEN
    PERFORM affect_project(p_table, p_id);
  END IF;
END;
$$;

CREATE FUNCTION affect_unproject(p_table text, p_id bigint) RETURNS void
    LANGUAGE plpgsql
    AS $$
BEGIN
  DELETE FROM citations c USING affect a
  WHERE c.derived_table = 'affect' AND c.derived_id = a.id
    AND a.legacy_table = p_table AND a.legacy_id = p_id;
  DELETE FROM affect WHERE legacy_table = p_table AND legacy_id = p_id;
END;
$$;

CREATE FUNCTION startles_link_affect() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  SELECT id INTO NEW.affect_id FROM affect
  WHERE legacy_table = 'observations' AND legacy_id = NEW.observation_id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER drive_events_affect_delete AFTER DELETE ON drive_events FOR EACH ROW EXECUTE FUNCTION affect_projection();
COMMENT ON TRIGGER drive_events_affect_delete ON drive_events IS 'affect_projection v1 when perception of perception';

CREATE TRIGGER drive_events_affect_insert AFTER INSERT ON drive_events FOR EACH ROW WHEN ((new.perception IS NOT NULL)) EXECUTE FUNCTION affect_projection();
COMMENT ON TRIGGER drive_events_affect_insert ON drive_events IS 'affect_projection v1 when perception of perception';

CREATE TRIGGER drive_events_affect_update AFTER UPDATE OF perception ON drive_events FOR EACH ROW WHEN ((old.perception IS DISTINCT FROM new.perception)) EXECUTE FUNCTION affect_projection();
COMMENT ON TRIGGER drive_events_affect_update ON drive_events IS 'affect_projection v1 when perception of perception';

CREATE TRIGGER images_affect_delete AFTER DELETE ON images FOR EACH ROW EXECUTE FUNCTION affect_projection();
COMMENT ON TRIGGER images_affect_delete ON images IS 'affect_projection v1 when emotion of emotion,known_as,written_by,event_id,told_by_entity_id,told_by_note';

CREATE TRIGGER images_affect_insert AFTER INSERT ON images FOR EACH ROW WHEN ((new.emotion IS NOT NULL)) EXECUTE FUNCTION affect_projection();
COMMENT ON TRIGGER images_affect_insert ON images IS 'affect_projection v1 when emotion of emotion,known_as,written_by,event_id,told_by_entity_id,told_by_note';

CREATE TRIGGER images_affect_update AFTER UPDATE OF emotion, known_as, written_by, event_id, told_by_entity_id, told_by_note ON images FOR EACH ROW WHEN (((old.emotion IS DISTINCT FROM new.emotion) OR (old.known_as IS DISTINCT FROM new.known_as) OR (old.written_by IS DISTINCT FROM new.written_by) OR (old.event_id IS DISTINCT FROM new.event_id) OR (old.told_by_entity_id IS DISTINCT FROM new.told_by_entity_id) OR (old.told_by_note IS DISTINCT FROM new.told_by_note))) EXECUTE FUNCTION affect_projection();
COMMENT ON TRIGGER images_affect_update ON images IS 'affect_projection v1 when emotion of emotion,known_as,written_by,event_id,told_by_entity_id,told_by_note';

CREATE TRIGGER inner_entries_affect_delete AFTER DELETE ON inner_entries FOR EACH ROW EXECUTE FUNCTION affect_projection();
COMMENT ON TRIGGER inner_entries_affect_delete ON inner_entries IS 'affect_projection v1 when body of body,kind,known_as,written_by,told_by_entity_id,told_by_note';

CREATE TRIGGER inner_entries_affect_insert AFTER INSERT ON inner_entries FOR EACH ROW WHEN ((new.body IS NOT NULL)) EXECUTE FUNCTION affect_projection();
COMMENT ON TRIGGER inner_entries_affect_insert ON inner_entries IS 'affect_projection v1 when body of body,kind,known_as,written_by,told_by_entity_id,told_by_note';

CREATE TRIGGER inner_entries_affect_update AFTER UPDATE OF body, kind, known_as, written_by, told_by_entity_id, told_by_note ON inner_entries FOR EACH ROW WHEN (((old.body IS DISTINCT FROM new.body) OR (old.kind IS DISTINCT FROM new.kind) OR (old.known_as IS DISTINCT FROM new.known_as) OR (old.written_by IS DISTINCT FROM new.written_by) OR (old.told_by_entity_id IS DISTINCT FROM new.told_by_entity_id) OR (old.told_by_note IS DISTINCT FROM new.told_by_note))) EXECUTE FUNCTION affect_projection();
COMMENT ON TRIGGER inner_entries_affect_update ON inner_entries IS 'affect_projection v1 when body of body,kind,known_as,written_by,told_by_entity_id,told_by_note';

CREATE TRIGGER journals_affect_delete AFTER DELETE ON journals FOR EACH ROW EXECUTE FUNCTION affect_projection();
COMMENT ON TRIGGER journals_affect_delete ON journals IS 'affect_projection v1 when emotion of emotion,known_as,written_by,event_id,told_by_entity_id,told_by_note,journal_type';

CREATE TRIGGER journals_affect_insert AFTER INSERT ON journals FOR EACH ROW WHEN ((new.emotion IS NOT NULL)) EXECUTE FUNCTION affect_projection();
COMMENT ON TRIGGER journals_affect_insert ON journals IS 'affect_projection v1 when emotion of emotion,known_as,written_by,event_id,told_by_entity_id,told_by_note,journal_type';

CREATE TRIGGER journals_affect_update AFTER UPDATE OF emotion, known_as, written_by, event_id, told_by_entity_id, told_by_note, journal_type ON journals FOR EACH ROW WHEN (((old.emotion IS DISTINCT FROM new.emotion) OR (old.known_as IS DISTINCT FROM new.known_as) OR (old.written_by IS DISTINCT FROM new.written_by) OR (old.event_id IS DISTINCT FROM new.event_id) OR (old.told_by_entity_id IS DISTINCT FROM new.told_by_entity_id) OR (old.told_by_note IS DISTINCT FROM new.told_by_note) OR (old.journal_type IS DISTINCT FROM new.journal_type))) EXECUTE FUNCTION affect_projection();
COMMENT ON TRIGGER journals_affect_update ON journals IS 'affect_projection v1 when emotion of emotion,known_as,written_by,event_id,told_by_entity_id,told_by_note,journal_type';

CREATE TRIGGER observations_affect_delete AFTER DELETE ON observations FOR EACH ROW EXECUTE FUNCTION affect_projection();
COMMENT ON TRIGGER observations_affect_delete ON observations IS 'affect_projection v1 when emotion of emotion,known_as,written_by,event_id,told_by_entity_id,told_by_note,source';

CREATE TRIGGER observations_affect_insert AFTER INSERT ON observations FOR EACH ROW WHEN ((new.emotion IS NOT NULL)) EXECUTE FUNCTION affect_projection();
COMMENT ON TRIGGER observations_affect_insert ON observations IS 'affect_projection v1 when emotion of emotion,known_as,written_by,event_id,told_by_entity_id,told_by_note,source';

CREATE TRIGGER observations_affect_update AFTER UPDATE OF emotion, known_as, written_by, event_id, told_by_entity_id, told_by_note, source ON observations FOR EACH ROW WHEN (((old.emotion IS DISTINCT FROM new.emotion) OR (old.known_as IS DISTINCT FROM new.known_as) OR (old.written_by IS DISTINCT FROM new.written_by) OR (old.event_id IS DISTINCT FROM new.event_id) OR (old.told_by_entity_id IS DISTINCT FROM new.told_by_entity_id) OR (old.told_by_note IS DISTINCT FROM new.told_by_note) OR (old.source IS DISTINCT FROM new.source))) EXECUTE FUNCTION affect_projection();
COMMENT ON TRIGGER observations_affect_update ON observations IS 'affect_projection v1 when emotion of emotion,known_as,written_by,event_id,told_by_entity_id,told_by_note,source';

CREATE TRIGGER relational_state_affect_delete AFTER DELETE ON relational_state FOR EACH ROW EXECUTE FUNCTION affect_projection();
COMMENT ON TRIGGER relational_state_affect_delete ON relational_state IS 'affect_projection v1 when feeling of feeling,intensity,entity_id,retracted_at,retraction_note';

CREATE TRIGGER relational_state_affect_insert AFTER INSERT ON relational_state FOR EACH ROW WHEN ((new.feeling IS NOT NULL)) EXECUTE FUNCTION affect_projection();
COMMENT ON TRIGGER relational_state_affect_insert ON relational_state IS 'affect_projection v1 when feeling of feeling,intensity,entity_id,retracted_at,retraction_note';

CREATE TRIGGER relational_state_affect_update AFTER UPDATE OF feeling, intensity, entity_id, retracted_at, retraction_note ON relational_state FOR EACH ROW WHEN (((old.feeling IS DISTINCT FROM new.feeling) OR (old.intensity IS DISTINCT FROM new.intensity) OR (old.entity_id IS DISTINCT FROM new.entity_id) OR (old.retracted_at IS DISTINCT FROM new.retracted_at) OR (old.retraction_note IS DISTINCT FROM new.retraction_note))) EXECUTE FUNCTION affect_projection();
COMMENT ON TRIGGER relational_state_affect_update ON relational_state IS 'affect_projection v1 when feeling of feeling,intensity,entity_id,retracted_at,retraction_note';

CREATE TRIGGER self_reads_affect_delete AFTER DELETE ON self_reads FOR EACH ROW EXECUTE FUNCTION affect_projection();
COMMENT ON TRIGGER self_reads_affect_delete ON self_reads IS 'affect_projection v1 when content of content';

CREATE TRIGGER self_reads_affect_insert AFTER INSERT ON self_reads FOR EACH ROW WHEN ((new.content IS NOT NULL)) EXECUTE FUNCTION affect_projection();
COMMENT ON TRIGGER self_reads_affect_insert ON self_reads IS 'affect_projection v1 when content of content';

CREATE TRIGGER self_reads_affect_update AFTER UPDATE OF content ON self_reads FOR EACH ROW WHEN ((old.content IS DISTINCT FROM new.content)) EXECUTE FUNCTION affect_projection();
COMMENT ON TRIGGER self_reads_affect_update ON self_reads IS 'affect_projection v1 when content of content';

CREATE TRIGGER startles_link_affect BEFORE INSERT ON startles FOR EACH ROW WHEN (((new.affect_id IS NULL) AND (new.observation_id IS NOT NULL))) EXECUTE FUNCTION startles_link_affect();
COMMENT ON TRIGGER startles_link_affect ON startles IS 'startles_link_affect v1';

-- ============================================================================
-- Embedding waiting
-- Keeps embedding_waiting equal to the rows that have no vector, so word
-- search does not have to anti-join.
-- ============================================================================

CREATE FUNCTION embedding_waiting_key(vid text, stype text, sid integer) RETURNS text[]
    LANGUAGE plpgsql IMMUTABLE
    AS $_$
DECLARE
  m TEXT[];
BEGIN
  IF stype = 'observation' THEN
    RETURN ARRAY['observation', sid::text];
  END IF;
  m := regexp_match(vid, '^(journal|img|thread|identity|event|dream)-(.+)$');
  IF m IS NULL THEN
    RETURN NULL;
  END IF;
  IF m[1] <> 'thread' AND m[2] !~ '^[0-9]{1,18}$' THEN
    RETURN NULL;
  END IF;
  RETURN ARRAY[CASE m[1] WHEN 'img' THEN 'image' ELSE m[1] END, m[2]];
END;
$_$;

CREATE FUNCTION embedding_waiting_lost(k text[]) RETURNS void
    LANGUAGE plpgsql
    AS $_$
DECLARE
  tbl TEXT;
  live BOOLEAN;
BEGIN
  tbl := CASE k[1]
    WHEN 'observation' THEN 'observations' WHEN 'journal' THEN 'journals' WHEN 'image' THEN 'images'
    WHEN 'thread' THEN 'threads' WHEN 'identity' THEN 'identity' WHEN 'event' THEN 'events'
    WHEN 'dream' THEN 'dreams' END;
  IF tbl IS NULL OR to_regclass(tbl) IS NULL THEN
    RETURN;
  END IF;
  IF k[1] = 'thread' THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM threads WHERE id = $1)' INTO live USING k[2];
  ELSE
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I WHERE id = $1)', tbl) INTO live USING k[2]::bigint;
  END IF;
  IF NOT live THEN
    RETURN;
  END IF;
  -- Listed without asking whether another vector is left (see the header):
  -- under READ COMMITTED two concurrent deletes would each still see the other.
  INSERT INTO embedding_waiting (source_type, source_key) VALUES (k[1], k[2]) ON CONFLICT DO NOTHING;
END;
$_$;

CREATE FUNCTION embedding_waiting_rebuild() RETURNS bigint
    LANGUAGE plpgsql
    AS $$
DECLARE
  c TEXT[];
  n BIGINT;
BEGIN
  DELETE FROM embedding_waiting;
  -- kind, table, the test that a vector s has.
  FOREACH c SLICE 1 IN ARRAY ARRAY[
    ARRAY['observation', 'observations', 'em.source_type = ''observation'' AND em.source_id = s.id'],
    ARRAY['journal', 'journals', 'em.id = ''journal-'' || s.id'],
    ARRAY['image', 'images', 'em.id = ''img-'' || s.id'],
    ARRAY['thread', 'threads', 'em.id = ''thread-'' || s.id'],
    ARRAY['identity', 'identity', 'em.id = ''identity-'' || s.id'],
    ARRAY['event', 'events', 'em.id = ''event-'' || s.id'],
    ARRAY['dream', 'dreams', 'em.id = ''dream-'' || s.id']
  ] LOOP
    IF to_regclass(c[2]) IS NOT NULL THEN
      EXECUTE format('INSERT INTO embedding_waiting (source_type, source_key)
                      SELECT %L, s.id::text FROM %I s
                      WHERE NOT EXISTS (SELECT 1 FROM embeddings em WHERE %s)
                      ON CONFLICT DO NOTHING', c[1], c[2], c[3]);
    END IF;
  END LOOP;
  SELECT count(*) INTO n FROM embedding_waiting;
  RETURN n;
END;
$$;

CREATE FUNCTION embedding_waiting_source() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM embedding_waiting WHERE source_type = TG_ARGV[0] AND source_key = OLD.id::text;
    RETURN NULL;
  END IF;
  INSERT INTO embedding_waiting (source_type, source_key) VALUES (TG_ARGV[0], NEW.id::text) ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;

CREATE FUNCTION embedding_waiting_vector() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  nk TEXT[];
  ok TEXT[];
BEGIN
  IF TG_OP <> 'DELETE' THEN
    nk := embedding_waiting_key(NEW.id, NEW.source_type, NEW.source_id);
    IF nk IS NOT NULL THEN
      DELETE FROM embedding_waiting WHERE source_type = nk[1] AND source_key = nk[2];
    END IF;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    ok := embedding_waiting_key(OLD.id, OLD.source_type, OLD.source_id);
    IF ok IS NOT NULL AND ok IS DISTINCT FROM nk THEN
      PERFORM embedding_waiting_lost(ok);
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER dreams_keep_waiting AFTER INSERT OR DELETE ON dreams FOR EACH ROW EXECUTE FUNCTION embedding_waiting_source('dream');

CREATE TRIGGER events_keep_waiting AFTER INSERT OR DELETE ON events FOR EACH ROW EXECUTE FUNCTION embedding_waiting_source('event');

CREATE TRIGGER identity_keep_waiting AFTER INSERT OR DELETE ON identity FOR EACH ROW EXECUTE FUNCTION embedding_waiting_source('identity');

CREATE TRIGGER images_keep_waiting AFTER INSERT OR DELETE ON images FOR EACH ROW EXECUTE FUNCTION embedding_waiting_source('image');

CREATE TRIGGER journals_keep_waiting AFTER INSERT OR DELETE ON journals FOR EACH ROW EXECUTE FUNCTION embedding_waiting_source('journal');

CREATE TRIGGER observations_keep_waiting AFTER INSERT OR DELETE ON observations FOR EACH ROW EXECUTE FUNCTION embedding_waiting_source('observation');

CREATE TRIGGER threads_keep_waiting AFTER INSERT OR DELETE ON threads FOR EACH ROW EXECUTE FUNCTION embedding_waiting_source('thread');

CREATE TRIGGER embeddings_keep_waiting AFTER INSERT OR DELETE OR UPDATE OF id, source_type, source_id ON embeddings FOR EACH ROW EXECUTE FUNCTION embedding_waiting_vector();

-- ============================================================================
-- Provenance rules
-- A derived row must cite what it was derived from (derived_must_cite is
-- created disabled; a mind switches it on per table), and consolidated rows
-- are derived.
-- ============================================================================

CREATE FUNCTION derived_must_cite() RETURNS trigger
    LANGUAGE plpgsql
    AS $_$
DECLARE
  still_derived BOOLEAN;
  pass TEXT;
  flags JSONB;
BEGIN
  -- The row may have been deleted or relabelled later in the same transaction.
  EXECUTE format('SELECT known_as = ''derived'' FROM %I WHERE id = $1', TG_TABLE_NAME)
    INTO still_derived USING NEW.id;
  IF still_derived IS NOT TRUE THEN
    RETURN NULL;
  END IF;

  pass := CASE WHEN NEW.written_by LIKE 'daemon:%' THEN split_part(NEW.written_by, ':', 2)
               ELSE NEW.written_by END;
  SELECT value INTO flags FROM mind_settings WHERE key = 'derived_must_cite';
  IF pass IS NULL OR flags IS NULL OR jsonb_typeof(flags -> pass) IS DISTINCT FROM 'boolean'
     OR (flags ->> pass)::boolean IS NOT TRUE THEN
    RETURN NULL;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM citations WHERE derived_table = TG_TABLE_NAME AND derived_id = NEW.id) THEN
    RAISE EXCEPTION 'derived_must_cite: %.% (written_by %) is derived and cites nothing', TG_TABLE_NAME, NEW.id, NEW.written_by
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$_$;

CREATE FUNCTION consolidated_is_derived() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.source = 'consolidated' AND NEW.known_as IS NULL THEN
    NEW.known_as := 'derived';
    NEW.written_by := COALESCE(NEW.written_by, 'daemon:consolidation');
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION consolidation_group_cites() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.consolidated_observation_id IS NOT NULL THEN
    INSERT INTO citations (derived_table, derived_id, source_table, source_id, role, pass)
    SELECT 'observations', NEW.consolidated_observation_id, 'observations', s::text, 'summarizes', 'daemon:consolidation'
    FROM unnest(NEW.source_observation_ids) AS s
    WHERE s IS NOT NULL
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER derived_must_cite AFTER INSERT ON dreams DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.known_as = 'derived'::text)) EXECUTE FUNCTION derived_must_cite();

ALTER TABLE dreams DISABLE TRIGGER derived_must_cite;

CREATE CONSTRAINT TRIGGER derived_must_cite AFTER INSERT ON journals DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.known_as = 'derived'::text)) EXECUTE FUNCTION derived_must_cite();

ALTER TABLE journals DISABLE TRIGGER derived_must_cite;

CREATE CONSTRAINT TRIGGER derived_must_cite AFTER INSERT ON observations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.known_as = 'derived'::text)) EXECUTE FUNCTION derived_must_cite();

ALTER TABLE observations DISABLE TRIGGER derived_must_cite;

CREATE TRIGGER observations_consolidated_is_derived BEFORE INSERT ON observations FOR EACH ROW EXECUTE FUNCTION consolidated_is_derived();

CREATE TRIGGER consolidation_groups_cite AFTER INSERT ON consolidation_groups FOR EACH ROW EXECUTE FUNCTION consolidation_group_cites();

-- ============================================================================
-- Small rules
-- Ids kept in step, kinds derived, guards.
-- ============================================================================

CREATE FUNCTION relations_sync_ids() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  n TEXT;
BEGIN
  IF TG_OP = 'INSERT' OR NEW.from_entity_id IS DISTINCT FROM OLD.from_entity_id THEN
    IF NEW.from_entity_id IS NOT NULL THEN
      SELECT name INTO n FROM entities WHERE id = NEW.from_entity_id;
      IF n IS NOT NULL THEN NEW.from_entity := n; END IF;
    ELSIF TG_OP = 'INSERT' THEN
      SELECT id INTO NEW.from_entity_id FROM entities WHERE name = NEW.from_entity;
    END IF;
    -- An id cleared on UPDATE (the entity was deleted) keeps its name.
  ELSIF NEW.from_entity IS DISTINCT FROM OLD.from_entity THEN
    SELECT id INTO NEW.from_entity_id FROM entities WHERE name = NEW.from_entity;
  END IF;

  n := NULL;
  IF TG_OP = 'INSERT' OR NEW.to_entity_id IS DISTINCT FROM OLD.to_entity_id THEN
    IF NEW.to_entity_id IS NOT NULL THEN
      SELECT name INTO n FROM entities WHERE id = NEW.to_entity_id;
      IF n IS NOT NULL THEN NEW.to_entity := n; END IF;
    ELSIF TG_OP = 'INSERT' THEN
      SELECT id INTO NEW.to_entity_id FROM entities WHERE name = NEW.to_entity;
    END IF;
  ELSIF NEW.to_entity IS DISTINCT FROM OLD.to_entity THEN
    SELECT id INTO NEW.to_entity_id FROM entities WHERE name = NEW.to_entity;
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION relational_state_sync_id() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.entity_id IS NULL THEN
      NEW.entity_id := person_entity_id(NEW.person);
    END IF;
  ELSIF NEW.entity_id IS NOT DISTINCT FROM OLD.entity_id AND NEW.person IS DISTINCT FROM OLD.person THEN
    NEW.entity_id := person_entity_id(NEW.person);
  END IF;

  IF NEW.entity_id IS NULL AND (TG_OP = 'INSERT' OR NEW.person IS DISTINCT FROM OLD.person) THEN
    -- A report that fails must never cost the feeling its row.
    BEGIN
      INSERT INTO migration_reports (step, item, detail)
      SELECT '0028:relational_state_sync', 'unresolved person',
             jsonb_build_object('table', 'relational_state', 'id', NEW.id, 'person', NEW.person)
      WHERE NOT EXISTS (
        SELECT 1 FROM migration_reports
        WHERE step = '0028:relational_state_sync' AND detail->>'person' IS NOT DISTINCT FROM NEW.person
      );
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'relational_state_sync_id: could not report unresolved person %: %', NEW.person, SQLERRM;
    END;
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION identity_derive_kind() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NEW.kind IS NULL THEN
    NEW.kind := lower(regexp_replace(split_part(NEW.section, '.', 1), '[^a-z0-9_]+', '_', 'g'));
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION mind_settings_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
    BEGIN
      IF NEW.updated_at IS NOT DISTINCT FROM OLD.updated_at THEN
        NEW.updated_at := NOW();
      END IF;
      RETURN NEW;
    END $$;

CREATE FUNCTION organs_guard() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
  live INTEGER;
  kind TEXT;
  gone TIMESTAMPTZ;
BEGIN
  IF TG_TABLE_NAME = 'organs' THEN
    IF NEW.origin = 'grown' AND NEW.retired_at IS NULL THEN
      -- One grower at a time: two accepts committing together would each
      -- count 3 under READ COMMITTED. The second waits here, then counts
      -- with a fresh snapshot that sees the first.
      PERFORM pg_advisory_xact_lock(hashtext('organs_guard'));
      SELECT COUNT(*) INTO live FROM organs
      WHERE origin = 'grown' AND retired_at IS NULL AND name <> NEW.name;
      IF live >= 4 THEN
        RAISE EXCEPTION 'a mind grows at most 4 organs at once (% live)', live
          USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  -- organ_entries
  SELECT origin, retired_at INTO kind, gone FROM organs WHERE name = NEW.organ;
  IF kind IS DISTINCT FROM 'grown' THEN
    RAISE EXCEPTION 'organ % is not a grown organ; only a grown organ writes organ_entries', NEW.organ
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' AND gone IS NOT NULL THEN
    RAISE EXCEPTION 'organ % is retired', NEW.organ USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER relations_sync_ids BEFORE INSERT OR UPDATE OF from_entity, to_entity, from_entity_id, to_entity_id ON relations FOR EACH ROW EXECUTE FUNCTION relations_sync_ids();

CREATE TRIGGER relational_state_sync_id BEFORE INSERT OR UPDATE OF person, entity_id ON relational_state FOR EACH ROW EXECUTE FUNCTION relational_state_sync_id();

CREATE TRIGGER identity_derive_kind_trg BEFORE INSERT OR UPDATE ON identity FOR EACH ROW EXECUTE FUNCTION identity_derive_kind();

CREATE TRIGGER mind_settings_updated_at BEFORE UPDATE ON mind_settings FOR EACH ROW EXECUTE FUNCTION mind_settings_updated_at();

CREATE TRIGGER organ_entries_guard BEFORE INSERT OR UPDATE OF organ ON organ_entries FOR EACH ROW EXECUTE FUNCTION organs_guard();

CREATE TRIGGER organs_guard BEFORE INSERT OR UPDATE ON organs FOR EACH ROW EXECUTE FUNCTION organs_guard();

-- ============================================================================
-- Seed rows
-- The rows a fresh database starts with: three switches, off, and the
-- built-in organs.
-- ============================================================================

-- Three switches, all off. event_gather and mood_cloud are read through readMindFlag (a missing row is off
-- too; these are written so they can be seen); derived_must_cite is read by the trigger function of that name.
INSERT INTO mind_settings (key, value) VALUES
  ('event_gather', 'false'),
  ('derived_must_cite', '{"dream": false, "reflection": false, "consolidation": false}'),
  ('mood_cloud', 'false');

-- The built-in organs: the regions, plus the drives layer. Grown organs are added by the mind.
INSERT INTO organs (name, origin, lineage, purpose, verbs, feeds) VALUES
  ('ritual', 'builtin', 'region:ritual', 'Landing, grounding and tending: the wake practices.', '[{"verb": "ritual_orient"}, {"verb": "ritual_ground"}, {"verb": "ritual_tend"}]', '{"dreams": false, "orient": true, "search": false}'),
  ('mind', 'builtin', 'region:mind', 'Attention: writing, finding and sitting with memory, and surgery on it.', '[{"verb": "mind_write"}, {"verb": "mind_search"}, {"verb": "mind_sit"}, {"verb": "mind_store_image"}, {"verb": "mind_edit"}, {"verb": "mind_delete"}, {"verb": "mind_archive"}, {"verb": "mind_health"}, {"verb": "organ_grow"}]', '{"dreams": true, "orient": true, "search": true}'),
  ('spine', 'builtin', 'region:spine', 'Who I am: the identity rows, and how I have changed.', '[{"verb": "spine_read"}, {"verb": "spine_amend"}, {"verb": "self_mark"}]', '{"dreams": false, "orient": true, "search": true}'),
  ('compass', 'builtin', 'region:compass', 'What I stand for: values, beliefs, boundaries and commitments.', '[{"verb": "compass_read"}, {"verb": "compass_assert"}, {"verb": "compass_calibrate"}, {"verb": "compass_refuse"}, {"verb": "compass_hold"}]', '{"dreams": false, "orient": false, "search": false}'),
  ('bonds', 'builtin', 'region:bonds', 'The people I am bound to, and how it is between us.', '[{"verb": "bond_enter"}]', '{"dreams": true, "orient": true, "search": false}'),
  ('episodes', 'builtin', 'region:episodes', 'Happenings: what happened, when, where and with whom.', '[{"verb": "episode_record"}, {"verb": "episode_recall"}]', '{"dreams": true, "orient": true, "search": true}'),
  ('active', 'builtin', 'region:active', 'What I am holding open: threads, tensions and context.', '[{"verb": "active_open"}, {"verb": "active_carry"}, {"verb": "active_tense"}, {"verb": "active_resolve"}, {"verb": "active_context"}]', '{"dreams": false, "orient": true, "search": true}'),
  ('weather', 'builtin', 'region:weather', 'Feeling: toward someone or no one, and the words I feel in.', '[{"verb": "weather_notice"}, {"verb": "weather_log"}, {"verb": "weather_word"}]', '{"dreams": true, "orient": true, "search": false}'),
  ('dreams', 'builtin', 'region:dreams', 'The night: dreams surfaced, kept or let go.', '[{"verb": "dream_surface"}, {"verb": "dream_discard"}]', '{"dreams": false, "orient": true, "search": true}'),
  ('drives', 'builtin', 'panksepp', 'The wanting layer: drives walked in one at a time, wants and small joys.', '[{"verb": "drive_state"}, {"verb": "drive_perceive"}, {"verb": "drive_touch"}, {"verb": "drive_walk_in"}, {"verb": "drive_tune"}, {"verb": "drive_safeword"}, {"verb": "drive_pulse"}, {"verb": "quietly_want"}, {"verb": "want_met"}, {"verb": "small_joy"}]', '{"dreams": false, "orient": true, "search": false}'),
  ('network', 'builtin', 'region:network', 'The entity graph: looking, walking, surveying and shaping it.', '[{"verb": "graph_look"}, {"verb": "graph_shape"}]', '{"dreams": false, "orient": false, "search": true}'),
  ('predictions', 'builtin', 'region:predictions', 'The ledger of claims, where past me is a party, not an authority.', '[{"verb": "predict"}, {"verb": "predict_resolve"}, {"verb": "predict_contest"}]', '{"dreams": false, "orient": false, "search": false}');
