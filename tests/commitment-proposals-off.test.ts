/**
 * commitment_proposals off (absent, or stored "off"): a pending commitment
 * proposal is shown nowhere in ritual_tend, and the list is the one it is
 * without it.
 */
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

import { handleMindProposals } from "../src/tools/ritual/tend";
import { startTestDb, type TestDb } from "./helpers/test-db";

let t: TestDb;

before(async () => {
  t = await startTestDb({ MIND_API_KEY: "test-key" });
});
after(async () => {
  await t.stop();
});
beforeEach(async () => {
  await t.db.exec(`
    TRUNCATE daemon_proposals RESTART IDENTITY CASCADE;
    DELETE FROM mind_settings WHERE key = 'commitment_proposals';
  `);
});

const absent = async () => {
  await t.db.query(`DELETE FROM mind_settings WHERE key = 'commitment_proposals'`);
};
const explicitOff = async () => {
  await t.db.query(
    `INSERT INTO mind_settings (key, value) VALUES ('commitment_proposals', '"off"'::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`);
};

for (const [name, apply] of [["no row", absent], ["explicit off", explicitOff]] as const) {
  test(`commitment_proposals off (${name}): ritual_tend lists as before, a pending commitment proposal is shown nowhere`, async () => {
    await apply();
    const baseline = await handleMindProposals(t.env, { action: "list" });
    assert.match(baseline, /## Pending Proposals \(0\)/);
    assert.match(baseline, /\*\*Actions \(ritual_tend\):\*\*/);
    // A commitment proposal would be listed as a relation if it showed: off hides it, so the text stays what it was without it.
    await t.db.query(
      `INSERT INTO daemon_proposals (proposal_type, status, reason, detail) VALUES ('commitment', 'pending', 'a sentence', $1::jsonb)`,
      [JSON.stringify({ sentence: "I will copy the code.", source: { table: "journals", id: 1 }, mode: "on" })]);
    const shown = await handleMindProposals(t.env, { action: "list" });
    assert.equal(shown, baseline);
    assert.doesNotMatch(shown, /copy the code/);
  });
}
