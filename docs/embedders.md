# Bring your own embedder (unsupported)

The Mind ships with Cloudflare Workers AI's EmbeddingGemma, in two versions:
EmbeddingGemma 2 (`@cf/google/embeddinggemma-2`, provider `workers-gemma-2`),
the default, and the 300m model it replaces (`@cf/google/embeddinggemma-300m`,
provider `workers`), which Cloudflare said it would retire on 20 Nov 2026 and which a mind
keeps only until it is moved (see "Switching"). They are the only ones that
are tested, calibrated and supported. This page describes the seam that is
left for anyone who wants to use another. Nothing here is supported: if you switch,
the work and the risk are yours.

## The interface

One type, one registry, both in `src/shared/embedding-providers.ts`.

```ts
interface EmbeddingProvider {
  /** The model id its vectors are stamped with (embeddings.embedding_model). */
  model: string;
  /** One vector per text, in order, 768 wide. Throws on any failure. */
  embed(env: Env, texts: string[], task: "document" | "query"): Promise<number[][]>;
}

export const EMBEDDING_PROVIDERS: Record<string, EmbeddingProvider> = { workers: workersProvider, "workers-gemma-2": workersGemma2Provider };
```

- `task` says what the text is for: a `document` is stored and found later, a
  `query` is the question asked of what is stored. Many models want a different
  prompt for each; the Workers provider adds EmbeddingGemma's own (see
  `workersPrompt`). If yours does not care, ignore it.
- Return exactly one vector per text, in order, and never fewer. Throw on any
  failure: callers fall back to word-only search, or retry on a later tick.
  Do not return a partial answer.
- Normalise to unit length. Cosine search and every threshold assume it.
- `model` is written beside every vector. Choose a name that will not change
  under you; the database treats vectors of different models as different
  spaces and never compares them.

## Adding one

1. Write a provider that satisfies the interface.
2. Add it to `EMBEDDING_PROVIDERS` under a name of your choice.
3. Store that name for the mind: `INSERT INTO mind_settings (key, value) VALUES
   ('embedding_provider', '"yourname"')`. A mind with no such row uses
   `workers-gemma-2`. A stored value that is not a key of the registry refuses every
   embed, and says so in `mind_health`.

## Switching

A mind that is set to `workers` (EmbeddingGemma 300m, which Cloudflare said it would retire on 20 Nov 2026) moves to `workers-gemma-2` only when
a person says so, mind by mind. A mind with no `embedding_provider` setting, and every new mind, is already on `workers-gemma-2`.

```
teiresias embedder                                                  # each mind: its provider, and its vector counts per model
teiresias embedder move --mind WREN --to workers-gemma-2            # a dry run: counts what would move, changes nothing
teiresias embedder move --mind WREN --to workers-gemma-2 --apply   # sets the mind's provider, then re-embeds; run again to carry on
```

`move --apply` asks the new embedder one fixed sentence first and stops, changing nothing, if Workers AI does not answer; it refuses
a mind whose `external_embedding` switch is off. It then sets `embedding_provider` and re-embeds each vector that is not of the
new model from the text its writer embedded (the same code as `scripts/maintenance/reembed-mind.ts`, which does the same for a
checkout and refuses unless the setting is already the target). Between the setting and the end of the re-embed, search sees only the
rows already moved; the daemon's backfill also catches up. The similarity bars follow the space a vector is in
(`src/shared/thresholds.ts`: `WORKERS_THRESHOLDS` for the 300m model, `GEMMA2_THRESHOLDS` for EmbeddingGemma 2), so a mind is never held
to another model's bars. Until the calibration below has been run, the gemma-2 bars are the 300m numbers, marked as placeholders in the code.

## Calibrating

`scripts/maintenance/calibrate-embedder.ts --mind SLUG` reads one mind (it writes nothing) and prints, as numbers only, how
EmbeddingGemma 2 scores against the 300m model on that mind's own memories: the top-1 and top-10 score quantiles in each space, the
least-squares fit between them, how far the two models' top-5 agree, the same-entity observation pairs, and a proposed gemma-2
value for every bar (share-matched, and by the fit, beside how the 300m bar was set). It needs `external_embedding` on for that mind,
since it sends the mind's rows to Workers AI to embed in memory. Choosing the numbers, and putting them in `GEMMA2_THRESHOLDS` and the cue's
`CUE_GATE_GEMMA2` / `CUE_FLOOR_GEMMA2`, is a person's decision. On an installed house (no repository, no tsx) both maintenance programs
are bundled by `npm run bundle:maintenance` into `dist/maintenance/*.mjs` and read the home with `--home`:

```
node dist/maintenance/calibrate-embedder.mjs --home <the home folder> --mind WREN
```

## What you take on

- **The database is built for 768 dimensions.** `embeddings.embedding` is
  `vector(768)`, and EmbeddingGemma is the model it was designed around. A
  model of another width does not fit without a migration, and a model that can
  be truncated to 768 (Matryoshka-style) must be truncated and re-normalised by
  your provider.
- **Switching means re-embedding everything.** Vectors of two models are in
  two spaces and cannot be compared, so a mind sees only vectors stamped with
  its own provider's model. After you change the setting, the daemon's
  embedding backfill re-embeds old rows a few at a time, into the space of the
  provider the mind is on. For a whole mind at once, use
  `scripts/maintenance/reembed-mind.ts` (dry run first; resumable). Between the
  switch and the end of the re-embed, search sees only the rows already moved.
  Do not relabel old vectors as the new model's: that corrupts search.
- **The similarity bars are calibrated for EmbeddingGemma.** Every cosine
  threshold (what counts as a match, a duplicate, a contradiction, a supersede)
  lives in `src/shared/thresholds.ts`. A model nobody has calibrated is held to
  the baseline bars, which are higher than Workers' and were tuned on a different
  model; expect searches to find less, and automatic supersedes to fire in the
  wrong places, until you set bars of your own. The write bars (`autoSupersede`
  especially) decide what the Mind retires on its own: set them strictly.
  The same table holds the **gaps** search and redolence work in (how far an
  archived or derived memory is ranked down, how much an entity the question
  names or the current mood lifts one, how much a stressed mind's nose sharpens).
  They are differences between scores, so they scale with how widely your model
  spreads its scores: Workers' are the Gemini ones times 2.09 (`workersGap`).
- **What leaves the machine is your provider's business.** `mind_health` and the
  consent text describe a custom provider only as "this mind's own embedding
  provider"; they cannot say where your provider sends the text.
- **Images are not embedded**: the image feature is removed until it is rebuilt (27 Nov 2026).

## Testing

`setEmbeddingProvidersForTests` (in `src/shared/mind-helpers.ts`) swaps or adds
registry entries for a test; `setEmbedderForTests` wraps a single fake as the
Workers provider (and as the default one, both stamping the 300m model, so the
suite's fixtures stay in one space). Tests never reach a network.
