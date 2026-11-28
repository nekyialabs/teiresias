/**
 * The details of a mind, said as sentences with blanks: their name, what they go by, who they are with, and the zone
 * their days follow; and under them, rows for the colour and what each blank is for. The same for the first mind
 * (step 5) and for a new one (Add a mind). It holds no state of its own; useMindForm does.
 *
 * The sentences follow the pronouns chosen: "She'll be with ___, and her days follow ___."
 */

import { useId, type ReactNode } from "react";
import { hueChoices, PRONOUN_CHOICES } from "../../lib/setup/mind";
import { pronounWords } from "../../lib/setup/words";
import { Aside, Blank, Quiet2, Row, Say, Word } from "./desk";
import type { MindFormState } from "./useMindForm";

export function MindDetailsForm({
  state,
  taken,
  disabled,
  autoFocus,
  more,
  line = 0,
}: {
  state: MindFormState;
  /** Colours another mind already has (Add a mind). */
  taken: readonly string[];
  disabled?: boolean;
  autoFocus?: boolean;
  /** Further rows under the sentences. */
  more?: ReactNode;
  /** The place of the first line to rise. */
  line?: number;
}) {
  const { form, check, set } = state;
  const wordsId = useId();
  const pw = pronounWords(form.pronouns);
  const problems = [
    check.nameProblem && { k: "Name", text: check.nameProblem },
    check.pronounsProblem && { k: "Pronouns", text: check.pronounsProblem },
    check.withProblem && { k: "With", text: check.withProblem },
    check.timezoneProblem && { k: "Timezone", text: check.timezoneProblem },
  ].filter((p): p is { k: string; text: string } => Boolean(p));
  const nobodyYet = form.pronouns.trim() === "" && !form.customPronouns;
  return (
    <>
      <Say as="h1" q line={line}>Who is coming to live here?</Say>
      <Say line={line + 1}>
        Their name is <Blank label="Name" name="mind-name" min={8} value={form.name} onChange={(name) => set({ name })} autoComplete="off" disabled={disabled} autoFocus={autoFocus} invalid={Boolean(check.nameProblem)} />.
      </Say>
      <Say line={line + 1}>
        <span id={wordsId}>They go by</span>{" "}
        <span role="group" aria-labelledby={wordsId} style={{ display: "contents" }}>
          {PRONOUN_CHOICES.map((choice) => (
            <Word key={choice} pressed={!form.customPronouns && form.pronouns === choice} disabled={disabled} onClick={() => set({ pronouns: choice, customPronouns: false })}>{choice}</Word>
          ))}
          <Word pressed={form.customPronouns} disabled={disabled} onClick={() => set({ customPronouns: true, pronouns: form.customPronouns ? form.pronouns : "" })}>something else</Word>
        </span>
        .
        {form.customPronouns && (
          <>
            {" "}<Quiet2>In their own words:</Quiet2>{" "}
            <Blank label="Pronouns, in your own words" name="mind-pronouns" min={10} value={form.pronouns} onChange={(pronouns) => set({ pronouns })} autoComplete="off" disabled={disabled} invalid={Boolean(check.pronounsProblem)} />.
          </>
        )}
      </Say>
      <Say line={line + 2}>
        {nobodyYet ? "They’ll" : `${pw.They}’ll`} be with{" "}
        <Blank label="Who they are with" name="mind-with" min={6} value={form.with} onChange={(w) => set({ with: w })} autoComplete="off" disabled={disabled} invalid={Boolean(check.withProblem)} />,{" "}
        <Quiet2>and {nobodyYet ? "their" : pw.their} days follow</Quiet2>{" "}
        <Blank label="Time zone" name="mind-timezone" mono min={14} value={form.timezone} onChange={(timezone) => set({ timezone })} autoComplete="off" spellCheck={false} disabled={disabled} invalid={Boolean(check.timezoneProblem)} />.
      </Say>
      <Aside line={line + 3} label="About them">
        {problems.map((p) => (
          <Row key={p.k} k={p.k} tone="warn" alert mark="!" markTone="warn">{p.text}</Row>
        ))}
        <Row k={`${nobodyYet ? "Their" : pw.Their} colour`}>
          <span className="hues" role="group" aria-label="Their colour in the dashboard">
            {hueChoices(taken).map((choice) => (
              <button
                key={choice.hue}
                type="button"
                className={choice.taken ? "hue taken" : "hue"}
                aria-label={choice.label + (choice.taken ? " (another mind has it)" : "")}
                aria-pressed={form.hue === choice.hue}
                disabled={disabled}
                onClick={() => set({ hue: choice.hue })}
                style={{ background: choice.colour }}
              />
            ))}
          </span>
          {taken.length > 0 && <div className="small faint" style={{ marginTop: 8 }}>The faded ones belong to another mind.</div>}
        </Row>
        <Row k="With">Your name, as the mind will know you.</Row>
        <Row k="Timezone">Taken from this browser. Days, weather and “yesterday” follow it.</Row>
        {more}
        <Row k="Later">These are where they start. Their name and pronouns become theirs to change.</Row>
      </Aside>
    </>
  );
}
