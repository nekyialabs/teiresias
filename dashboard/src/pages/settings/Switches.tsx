/**
 * A mind's switches in Settings: what it may send out (the four outward flows, each confirmed before it is
 * turned on), the features it may use, and whether the house may see it (read only: the mind's own choice).
 * The rules are in lib/views/settings.ts; this draws them. A switch the house may not set has no control.
 */

import { useState } from "react";
import { Button, Chip, Confirm, ErrorNote, Note, Switch } from "../../kit";
import { ago } from "../../lib/format";
import { setSwitch } from "../../lib/views/calls";
import { afterSwitchWords, changedWords, displayName, groupSwitches, hasControl, needsWords, planSwitch, unmetNeeds, type MindDetail, type SwitchRow } from "../../lib/views/settings";
import { drawerHeadings } from "../../lib/views/settingsDrawer";
import { Section } from "./Section";
import { useDoing } from "./useDoing";

/** `out` is what the mind may send out; `rest` is the features and who may see the mind. Two parts so a page can put the connectors between them. */
export function Switches({ detail, part, onDone }: { detail: MindDetail; part: "out" | "rest"; onDone: () => void }) {
  const doing = useDoing();
  const [asking, setAsking] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const name = displayName(detail);
  const heads = drawerHeadings(name, detail.pronouns);
  const rows = detail.switches ?? [];
  const groups = groupSwitches(rows);
  const now = Date.now();

  async function apply(sw: SwitchRow, next: boolean): Promise<void> {
    const answer = await doing.run(sw.key, () => setSwitch(detail.slug, sw.key, next));
    if (!answer.ok) return;
    setAsking(null);
    // An answer that named no switch is still a success; it is taken as written, since the server did not say it already was so.
    const { switch: after, changed } = answer.value;
    setSaid(afterSwitchWords({ label: sw.label, on: after?.on ?? next }, changed || after === null, name));
    onDone();
  }

  function flip(sw: SwitchRow, next: boolean): void {
    const plan = planSwitch(sw, next, name);
    if (plan.action === "none") return;
    if (plan.action === "confirm") {
      doing.clear();
      setAsking(sw.key);
      return;
    }
    void apply(sw, next);
  }

  function row(sw: SwitchRow, outward: boolean) {
    const plan = planSwitch(sw, true, name);
    const needsLine = needsWords(unmetNeeds(sw, rows));
    const detailLine = (
      <>
        {outward ? <span className="small faint" style={{ display: "block", marginTop: 2 }}>{changedWords(sw, (iso) => ago(iso, now))}</span> : null}
        {needsLine ? <span className="small" style={{ display: "block", marginTop: 2, color: "var(--note-amber-text)" }}>{needsLine}</span> : null}
      </>
    );
    if (!hasControl(sw)) {
      return (
        <div className="opt" key={sw.key}>
          <div className="what">
            <span className="name">{sw.label}</span>
            <span className="muted">{sw.description}</span>
            <span className="small faint">{plan.action === "none" ? plan.why : ""}</span>
          </div>
          <Chip tone={sw.on ? "blue" : "plain"}>{sw.on ? "on" : "off"}</Chip>
        </div>
      );
    }
    return (
      <div key={sw.key}>
        <Switch
          label={sw.label}
          checked={sw.on}
          disabled={doing.busy !== null}
          description={<>{sw.description}{detailLine}</>}
          aside={outward ? <Chip tone={sw.on ? "amber" : "plain"}>{sw.on ? "leaves this computer" : "stays here"}</Chip> : undefined}
          onChange={(next) => flip(sw, next)}
        />
        {asking === sw.key && <Ask sw={sw} name={name} busy={doing.busy === sw.key} onConfirm={() => void apply(sw, true)} onCancel={() => setAsking(null)} />}
      </div>
    );
  }

  return (
    <>
      {doing.error ? <ErrorNote error={doing.error} title="That switch was not changed." /> : null}
      {said && <Note role="status" action={<button type="button" className="linkbtn" onClick={() => setSaid(null)}>Dismiss</button>}>{said}</Note>}
      {part === "out" && groups.consent.length > 0 && (
        <Section title={heads.sendOut}>
          <p className="dr-lede">Each of these sends {name}&rsquo;s words to an outside service when it is on. All are off until you turn them on. {name} is told at the next landing whenever one changes.</p>
          <div className="dr-opts">{groups.consent.map((sw) => row(sw, true))}</div>
        </Section>
      )}
      {part === "rest" && groups.features.length > 0 && (
        <Section title={heads.features}>
          <p className="dr-lede">{name} is told at the next landing when one turns on or off. A feature can take about a minute to show in {name}&rsquo;s tools.</p>
          <div className="dr-opts">{groups.features.map((sw) => row(sw, false))}</div>
        </Section>
      )}
      {part === "rest" && groups.visibility.length > 0 && (
        <Section title={heads.visibility}>
          <p className="dr-lede">Shown, not set here.</p>
          <div className="dr-opts">{groups.visibility.map((sw) => row(sw, false))}</div>
        </Section>
      )}
      {part === "out" && rows.length === 0 && <Note tone="amber">No switches were listed for {name}.</Note>}
    </>
  );
}

function Ask({ sw, name, busy, onConfirm, onCancel }: { sw: SwitchRow; name: string; busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  const plan = planSwitch(sw, true, name);
  if (plan.action !== "confirm") return null;
  return (
    <Confirm label={plan.title} onCancel={onCancel}>
      <Note tone="amber" icon="!">
        <strong>{plan.title}</strong> {plan.body}
      </Note>
      <div className="row">
        <Button variant="primary" small disabled={busy} onClick={onConfirm}>{busy ? "Turning on…" : plan.confirmLabel}</Button>
        <Button small disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
    </Confirm>
  );
}
