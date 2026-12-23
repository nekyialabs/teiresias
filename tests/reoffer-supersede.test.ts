// Re-offer (scripts/maintenance/lib/reoffer-supersede.ts): an observation an older rule retired comes back as a pending
// "possible supersede" in the mind's own tend. Dry run changes nothing; apply is one transaction; the cap, a no that stays
// a no, chains, and the words never printed.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { applyReoffer, planReofferReadOnly, renderReofferPlan, type ReofferWrite } from "../scripts/maintenance/lib/reoffer-supersede";
import { idList } from "../scripts/maintenance/reoffer-supersede";
import { acceptSupersedeProposal, rejectSupersedeProposal, supersedeOffersSection } from "../src/memory/supersede";
import { PROPOSAL_PENDING_CAP } from "../src/shared/constants";
import { startTestDb, type TestDb } from "./helpers/test-db";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type R = Record<string, any>;
let t: TestDb;
before(async () => { t = await startTestDb(); });
after(async () => t.stop());
beforeEach(async () => {
  await t.db.exec(`TRUNCATE observations, entities, embeddings, daemon_proposals RESTART IDENTITY CASCADE`);
  await t.db.exec(`INSERT INTO entities (name, entity_type, primary_context) VALUES ('Tova', 'person', 'default')`);
});

const LONG_A = "the lighthouse keeper kept an orchard ledger by the harbour wall ".repeat(6);   // over 280
const LONG_B = "a different evening entirely, about kettles and the night train home ".repeat(6);
const SHORT_A = "lives in Leeds";
const SHORT_B = "moved to York";

const vec = (zeros: number): string => `[${Array.from({ length: 768 }, (_, i) => (i < zeros ? 0 : 1)).join(",")}]`;

async function obs(content: string, daysAgo: number, vecZeros: number | null = 0, model = "m1"): Promise<number> {
  const id = (await t.db.query<{ id: number }>(
    `INSERT INTO observations (entity_id, content, context, added_at) VALUES (1, $1, 'default', NOW() - ($2 || ' days')::interval) RETURNING id`,
    [content, String(daysAgo)])).rows[0].id;
  if (vecZeros !== null) {
    await t.db.query(`INSERT INTO embeddings (id, source_type, source_id, embedding, embedding_model) VALUES ($1, 'observation', $2, $3::vector, $4)`,
      [`obs-1-${id}`, id, vec(vecZeros), model]);
  }
  return id;
}

/** Retire `old` in favour of `by`, as the old rule did, `daysAgo` days ago. */
async function retire(old: number, by: number, daysAgo: number): Promise<void> {
  await t.db.query(`UPDATE observations SET superseded_by = $1, valid_until = NOW() - ($3 || ' days')::interval WHERE id = $2`, [by, old, String(daysAgo)]);
  await t.db.query(`UPDATE observations SET supersedes = $1 WHERE id = $2`, [old, by]);
}

async function snapshot(): Promise<string> {
  const o = (await t.db.query<R>(`SELECT id, superseded_by, valid_until, supersedes FROM observations ORDER BY id`)).rows;
  const p = (await t.db.query<R>(`SELECT * FROM daemon_proposals ORDER BY id`)).rows;
  return JSON.stringify({ o, p });
}

const noLog = (_: ReofferWrite): void => {};

test("a dry run lists ids, lengths, overlap and similarity, never the words, and changes nothing", async () => {
  const a = await obs(LONG_A, 30);
  const b = await obs(LONG_B, 20, 100);
  await retire(a, b, 20);
  const before = await snapshot();

  const plan = await planReofferReadOnly(t.env, [a], 0);
  assert.equal(plan.refused, null);
  assert.equal(plan.pairs.length, 1);
  const p = plan.pairs[0];
  assert.equal(p.old_id, a);
  assert.equal(p.offer_to, b);
  assert.equal(p.group, "long_low");
  assert.ok(p.similarity > 0.9 && p.similarity < 0.95, `similarity ${p.similarity}`);
  assert.equal(await snapshot(), before);

  const text = renderReofferPlan("TOVA", plan, false) + JSON.stringify(plan);
  assert.doesNotMatch(text, /lighthouse|orchard|kettle|train|harbour/i);
  assert.match(text, /dry run: nothing was changed/);
});

test("apply brings the older one back and offers the pair; accept retires it again, reject keeps both", async () => {
  const a = await obs(LONG_A, 30);
  const b = await obs(LONG_B, 20, 100);
  await retire(a, b, 20);

  const log: ReofferWrite[] = [];
  const plan = await applyReoffer(t.env, "TOVA", [a], 0, [a], (w) => log.push(w));
  assert.equal(plan.refused, null);
  assert.deepEqual(log.map((w) => w.write), ["unretire", "clear_supersedes", "offer"]);

  const rows = (await t.db.query<R>(`SELECT id, superseded_by, valid_until, supersedes FROM observations ORDER BY id`)).rows;
  assert.equal(rows[0].superseded_by, null);
  assert.equal(rows[0].valid_until, null);
  assert.equal(rows[1].supersedes, null);

  const offer = (await t.db.query<R>(`SELECT * FROM daemon_proposals`)).rows[0];
  assert.equal(offer.proposal_type, "supersede");
  assert.equal(offer.status, "pending");
  assert.equal(offer.from_obs_id, a);
  assert.equal(offer.to_obs_id, b);
  assert.equal(Number(offer.confidence), plan.pairs[0].similarity);
  assert.equal(offer.detail.reoffered, true);
  assert.equal(offer.id, log[2].row);

  const section = await supersedeOffersSection(t.env);
  assert.equal(section.count, 1, "the offer shows in tend");

  const accepted = await acceptSupersedeProposal(t.env, {} as never, offer);
  assert.match(accepted, new RegExp(`${a}`));
  const after = (await t.db.query<R>(`SELECT superseded_by FROM observations WHERE id = $1`, [a])).rows[0];
  assert.equal(after.superseded_by, b, "accept retires it again");

  // The other answer, on a second pair.
  const c = await obs(LONG_A + " again", 40);
  const d = await obs(LONG_B + " again", 35, 100);
  await retire(c, d, 35);
  await applyReoffer(t.env, "TOVA", [c], 0, [c], noLog);
  const second = (await t.db.query<R>(`SELECT id FROM daemon_proposals WHERE from_obs_id = $1`, [c])).rows[0];
  await rejectSupersedeProposal(t.env, Number(second.id));
  const kept = (await t.db.query<R>(`SELECT superseded_by, valid_until FROM observations WHERE id = $1`, [c])).rows[0];
  assert.equal(kept.superseded_by, null);
  assert.equal(kept.valid_until, null);

  // A no stays a no: neither pair is offered again.
  const again = await planReofferReadOnly(t.env, [a, c], 0);
  assert.equal(again.pairs.length, 0);
  assert.match(again.skipped.map((s) => s.why).join(" | "), /already offered.*accepted|not superseded/);
  assert.match(again.skipped.find((s) => s.old_id === c)!.why, /not superseded|already offered/);
});

test("a chain: the offer names the live end, and the later rows are left alone", async () => {
  const a = await obs(LONG_A, 50);
  const b = await obs(LONG_B, 40, 50);
  const c = await obs(LONG_B + " third", 30, 100);
  await retire(a, b, 40);
  await retire(b, c, 30);

  const plan = await applyReoffer(t.env, "TOVA", [a], 0, [a], noLog);
  assert.equal(plan.pairs[0].offer_to, c);
  assert.deepEqual(plan.pairs[0].chain, [b, c]);
  const bRow = (await t.db.query<R>(`SELECT superseded_by, supersedes FROM observations WHERE id = $1`, [b])).rows[0];
  assert.equal(bRow.superseded_by, c, "b stays retired");
  assert.equal(bRow.supersedes, null, "b no longer points at a, which is back");
  const offer = (await t.db.query<R>(`SELECT from_obs_id, to_obs_id, detail FROM daemon_proposals`)).rows[0];
  assert.equal(offer.to_obs_id, c);
  assert.deepEqual(offer.detail.via_chain, [b, c]);
});

test("a run that would go over the pending cap is refused whole, and nothing changes", async () => {
  const a = await obs(LONG_A, 30);
  const b = await obs(LONG_B, 20, 100);
  await retire(a, b, 20);
  await t.db.query(
    `INSERT INTO daemon_proposals (proposal_type, reason, status) SELECT 'resonance', 'filler', 'pending' FROM generate_series(1, $1)`,
    [PROPOSAL_PENDING_CAP],
  );
  const before = await snapshot();
  const plan = await applyReoffer(t.env, "TOVA", [a], 0, [a], noLog);
  assert.match(plan.refused ?? "", /cap/);
  assert.equal(await snapshot(), before);
});

test("apply refuses when the pairs are not the ones the dry run showed", async () => {
  const a = await obs(LONG_A, 30);
  const b = await obs(LONG_B, 20, 100);
  await retire(a, b, 20);
  const before = await snapshot();
  const plan = await applyReoffer(t.env, "TOVA", [a], 0, [a, 999], noLog);
  assert.match(plan.refused ?? "", /not the ones expected/);
  assert.equal(await snapshot(), before);
});

test("a pair without vectors of one model is skipped, not offered with a made-up figure", async () => {
  const a = await obs(LONG_A, 30, 0, "m1");
  const b = await obs(LONG_B, 20, 100, "m2");
  await retire(a, b, 20);
  const plan = await planReofferReadOnly(t.env, [a], 0);
  assert.equal(plan.pairs.length, 0);
  assert.match(plan.skipped[0].why, /no vectors of one model/);
});

test("--next takes long low-overlap pairs first, oldest retired first, and short pairs last", async () => {
  const s1 = await obs(SHORT_A, 90);
  const s2 = await obs(SHORT_B, 80, 100);
  await retire(s1, s2, 80);                      // short, retired first of all
  const l1 = await obs(LONG_A, 70);
  const l2 = await obs(LONG_B, 60, 100);
  await retire(l1, l2, 60);                      // long, retired 60 days ago
  const m1 = await obs(LONG_A + " later", 50);
  const m2 = await obs(LONG_B + " later", 40, 100);
  await retire(m1, m2, 40);                      // long, retired 40 days ago

  const plan = await planReofferReadOnly(t.env, [], 3);
  assert.deepEqual(plan.pairs.map((p) => p.old_id), [l1, m1, s1]);
  const named = await planReofferReadOnly(t.env, [m1], 1);
  assert.deepEqual(named.pairs.map((p) => p.old_id), [m1, l1], "named ids first, then the next");
});

test("--next says what it left out, grouped by reason, and the order it takes; --expect counts only what is offered", async () => {
  const l1 = await obs(LONG_A, 70);
  const l2 = await obs(LONG_B, 60, 100);
  await retire(l1, l2, 60);                      // offerable
  const v1 = await obs(LONG_A + " no vector one", 65, null);
  const v2 = await obs(LONG_B + " no vector one", 55, 100);
  await retire(v1, v2, 55);                      // the older has no vector
  const w1 = await obs(LONG_A + " no vector two", 64, null);
  const w2 = await obs(LONG_B + " no vector two", 54, 100);
  await retire(w1, w2, 54);                      // the same reason again
  const d1 = await obs(LONG_A + " dead end", 63);
  const d2 = await obs(LONG_B + " dead end", 53, 100);
  await retire(d1, d2, 53);
  await t.db.query(`UPDATE observations SET archived_at = NOW() WHERE id = $1`, [d2]);   // nothing live at the end of its chain
  const before = await snapshot();

  const plan = await planReofferReadOnly(t.env, [], 5);
  assert.deepEqual(plan.pairs.map((p) => p.old_id), [l1], "only what will be offered is in the pairs");
  assert.deepEqual(plan.left_out.map((s) => s.old_id).sort((a, b) => a - b), [v1, w1, d1].sort((a, b) => a - b));
  assert.equal(plan.skipped.length, 0, "nothing was named, so nothing named was skipped");
  assert.equal(plan.next, 5);

  const text = renderReofferPlan("TOVA", plan, false);
  assert.match(text, /--next order: long pairs with low overlap first, then long with overlap >= 0\.3, then short; oldest retired first within each\./);
  assert.match(text, new RegExp(`left out by --next \\(2\\): no vectors of one model for both observations, so tend could not say how alike they are: ${v1}, ${w1}\\n`));
  assert.match(text, new RegExp(`left out by --next \\(1\\): no live newer observation at the end of its chain: ${d1}$`));
  assert.equal(text.split("\n").filter((l) => l.startsWith("left out by --next")).length, 2, "one line per reason");
  assert.doesNotMatch(text + JSON.stringify(plan), /lighthouse|orchard|kettle|train|harbour/i);
  assert.equal(await snapshot(), before);

  // The apply check is the pairs alone: the dry run's one pair is what --expect names.
  const applied = await applyReoffer(t.env, "TOVA", [], 5, [l1], noLog);
  assert.equal(applied.refused, null);
  assert.equal(applied.left_out.length, 3);
});

test("the order line is printed only when --next was used, and nothing is said of left-out ones that are not there", async () => {
  const a = await obs(LONG_A, 30);
  const b = await obs(LONG_B, 20, 100);
  await retire(a, b, 20);
  const named = renderReofferPlan("TOVA", await planReofferReadOnly(t.env, [a], 0), false);
  assert.doesNotMatch(named, /--next order|left out/);
  const next = renderReofferPlan("TOVA", await planReofferReadOnly(t.env, [], 1), false);
  assert.match(next, /--next order:/);
  assert.doesNotMatch(next, /left out/);
});

test("the pair line separates the similarity from the group, and the header uses the same separators", async () => {
  const a = await obs(LONG_A, 30);
  const b = await obs(LONG_B, 20, 100);
  await retire(a, b, 20);
  const lines = renderReofferPlan("TOVA", await planReofferReadOnly(t.env, [a], 0), false).split("\n");
  const pair = lines.find((l) => l.startsWith(`${a} -> ${b}`))!;
  assert.match(pair, /\d\.\d{3} {3,}long, low overlap/);
  assert.doesNotMatch(pair, /\d{3}long/);
  const header = lines.find((l) => l.startsWith("old -> offer to"))!;
  assert.match(header, /^old -> offer to {3}old\/new chars {3}retired {3,}overlap {3}similarity {3}group {3}\(chain\)$/);
});

test("ids on the command line are whole positive numbers", () => {
  assert.deepEqual(idList("60, 72,79", "--ids"), [60, 72, 79]);
  assert.throws(() => idList("60,x", "--ids"));
  assert.throws(() => idList("0", "--ids"));
});
