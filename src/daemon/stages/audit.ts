/**
 * Audit: the nightly checks that only read, and keep a report. The provenance
 * parity check and the ledger audit, each rate-limited to one run in 20 hours,
 * so the night's many ticks run each once. Shown to no mind in the tick; the
 * reports go to migration_reports, for mind_health.
 *
 * The parity check counts derived rows that cite nothing, so it runs after
 * the passes that write them (consolidate): a gist or a dream the tick wrote
 * uncited is counted the night it was written.
 */

import { parityTotals, runParityCheck } from "../parity";
import { ledgerAuditTotal, runLedgerAudit } from "../ledger-audit";
import { withLongScan } from "../../shared/long-scan";
import { PASS } from "../night-log";
import type { TickContext } from "./context";

/** Parity check, then ledger audit. Night only. */
export async function audit(ctx: TickContext): Promise<void> {
  const { env, now, isNight, pass, say } = ctx;

  // Provenance parity (phase 3 step 4) — rows that missed the write layer and
  // derived rows citing nothing, once a night, into migration_reports for
  // mind_health. Read-only apart from its report; rate-limits itself to one
  // run per 20h, so the night's many ticks run it once.
  if (isNight) {
    const parity = await pass(PASS.parity, () => withLongScan(env, (scanEnv) => runParityCheck(scanEnv)), (r) => {
      if (!r) return {};
      const { missing, uncited, affectDrift } = parityTotals(r);
      return { n: missing + uncited + affectDrift };
    });
    if (parity) {
      const { missing, uncited, affectDrift } = parityTotals(parity);
      if (missing || uncited || affectDrift) {
        say(`Parity: ${missing} new rows without written_by, ${uncited} derived rows without citations, ${affectDrift} affect rows out of step with their origins`);
      }
    }
  }

  // Ledger audit (phase 7 n2): spine and compass changes with no reason kept
  // in the self-change ledger, counted once a night into migration_reports,
  // every mind whatever its flags. Read-only apart from its report; shown to
  // no mind; rate-limits itself to one run per 20h, like parity.
  if (isNight) await pass(PASS.ledgerAudit, () => withLongScan(env, (scanEnv) => runLedgerAudit(scanEnv, now)), (r) => (r ? { n: ledgerAuditTotal(r) } : {}));
}
