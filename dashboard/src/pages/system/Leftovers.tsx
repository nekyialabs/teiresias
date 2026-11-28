/**
 * What an interrupted creation left behind: a database login and a database the server began and never
 * finished. Cleaning one drops exactly those two things and the record of them, after a confirmation.
 */

import { useState } from "react";
import { Button, Confirm, ErrorNote, Note } from "../../kit";
import { ago } from "../../lib/format";
import { cleanLeftover } from "../../lib/views/calls";
import { CLEAN_WORDS, leftoverWords, type Leftover } from "../../lib/views/system";
import { useDoing } from "../settings/useDoing";

export function Leftovers({ leftovers, onCleaned }: { leftovers: Leftover[]; onCleaned: () => void }) {
  const doing = useDoing();
  const [asking, setAsking] = useState<string | null>(null);
  const [cleaned, setCleaned] = useState<string | null>(null);

  async function clean(slug: string): Promise<void> {
    const answer = await doing.run(slug, () => cleanLeftover(slug));
    if (!answer.ok) return;
    setAsking(null);
    setCleaned(slug);
    onCleaned();
  }

  return (
    <section className="house-block" aria-labelledby="lo-h">
      <h3 className="label" id="lo-h">Left over from an unfinished start</h3>
      {cleaned && <Note role="status">The leftovers of {cleaned} were cleaned up.</Note>}
      {doing.error ? <ErrorNote error={doing.error} title="That was not cleaned up." /> : null}
      {leftovers.map((l) => (
        <div key={l.slug} className="col">
          <div className="between">
            <span>{leftoverWords(l, (iso) => ago(iso, Date.now()))}</span>
            <Button small variant="danger" disabled={doing.busy !== null} onClick={() => setAsking(asking === l.slug ? null : l.slug)} aria-expanded={asking === l.slug}>Clean up…</Button>
          </div>
          {asking === l.slug && (
            <Confirm label={`Clean up ${l.slug}`} onCancel={() => setAsking(null)} style={{ margin: 0 }}>
              <Note tone="amber" icon="!"><strong>Clean up {l.slug}?</strong> {CLEAN_WORDS}</Note>
              <div className="row">
                <Button small variant="danger" disabled={doing.busy !== null} onClick={() => void clean(l.slug)}>{doing.busy === l.slug ? "Cleaning…" : "Clean it up"}</Button>
                <Button small disabled={doing.busy !== null} onClick={() => setAsking(null)}>Cancel</Button>
              </div>
            </Confirm>
          )}
        </div>
      ))}
    </section>
  );
}
