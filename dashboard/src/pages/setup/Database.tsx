/** Step 3: the database. Read-only checks, said as one quiet line and then every step with its time; a failure says what to run. Markup only; the logic is in useDatabaseStep. */

import { useState } from "react";
import { Button, ErrorNote } from "../../kit";
import { msLabel } from "../../lib/views/units";
import { Aside, QuietLine, Quiet2, Row, Say, Stages, rise, type StageItem } from "./desk";
import { useDatabaseStep } from "./useDatabaseStep";

export function Database({ onDone }: { onDone: () => void }) {
  const d = useDatabaseStep();
  const [open, setOpen] = useState(false);
  const failed = d.data !== null && !d.mayContinue;
  const showLog = open || failed;
  const items: StageItem[] = d.data
    ? d.rows.map((r) => ({ state: r.state === "failed" ? "failed" : "done", text: r.text, took: r.took }))
    : d.state === "loading" || d.running ? [{ state: "run", text: "Asking the database…", took: "now" }] : [];
  const total = d.data ? d.data.checks.reduce((sum, c) => sum + (c.tookMs ?? 0), 0) : 0;
  const quiet = d.state === "error" ? "The checks could not be run." : !d.data || d.running ? "Asking the database…" : failed ? "Something needs your attention." : "Everything answers.";
  const rawLog = d.data ? d.data.checks.map((c) => `${c.key}: ${c.state} · ${c.detail || c.label}${c.tookMs === null ? "" : ` (${msLabel(c.tookMs)})`}`).join("\n") : "";
  return (
    <div className="desk">
      <div className="stack">
        <Say as="h1" line={0}>Now the house checks its place <span className="voice">to keep things.</span> <Quiet2>These are checks; nothing is changed.</Quiet2></Say>
        {d.state === "error" && <ErrorNote error={d.error} title="The checks could not be run." onRetry={d.again} />}
        <QuietLine working={d.running} lit={!d.running && d.mayContinue}>{quiet}</QuietLine>
        <Stages items={items} label="Database checks" line={1} />
        {d.data && (
          <div className="between rise" style={{ ...rise(2), alignItems: "center" }}>
            {failed ? <span /> : <Button small aria-expanded={showLog} aria-controls="database-log" onClick={() => setOpen(!showLog)}>{showLog ? "Hide what it is doing" : "Show what it is doing"}</Button>}
            <span className="small faint">{failed ? "needs attention" : `ready · ${msLabel(total)}`}</span>
          </div>
        )}
        {d.data && showLog && <pre id="database-log" className="code rawlog">{rawLog}</pre>}
        {failed && (
          <Aside label="What to do">
            <Row k="Problem" tone="bad" alert mark="!" markTone="bad">Something above needs your attention before going on. Fix it, then run the checks again.</Row>
          </Aside>
        )}
        {d.data && !failed && (
          <div className="stack tight rise" style={rise(2)}>
            <Aside label="Where it keeps things">
              <Row k="Data folder" mono>{d.data.dataFolder}</Row>
              <Row k="Listens on" mono>{d.data.listening}</Row>
              <Row k="Backups">Not scheduled. <span className="mono">teiresias backup</span> takes one.</Row>
            </Aside>
            <Say size="mid" q>Each mind will get its own database when you make it.</Say>
          </div>
        )}
        <div className="between rise" style={{ ...rise(3), alignItems: "center" }}>
          <div className="row">
            <Button onClick={d.again} disabled={d.running}>{d.running ? "Checking…" : "Run the checks again"}</Button>
            <Button variant="primary" onClick={onDone} disabled={!d.mayContinue}>Continue<span aria-hidden="true">→</span></Button>
          </div>
        </div>
        <span className="small faint">
          To use a Postgres server you already run, set Teiresias up with <span className="mono">teiresias init --external-postgres</span> (docs/install.md).
        </span>
      </div>
    </div>
  );
}
