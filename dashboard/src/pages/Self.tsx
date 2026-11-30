/**
 * A mind's own view of itself, its Self (/self, level 1), in the first person: who you are and how you have grown
 * (pages/self/SelfBody.tsx, read from /api/self/self), and under it what the house does on your behalf (GET
 * /api/self/me). Read only: it changes its own memories with its own tools.
 */

import { ErrorNote, Loading } from "../kit";
import { getOwnSelf } from "../lib/api";
import { ago, clockTime, plural, shortDate } from "../lib/format";
import { whenLabel } from "../lib/views/units";
import { ownPath } from "../lib/routes";
import type { MeResponse } from "../lib/types";
import { useSelf } from "../shell/MindShell";
import { usePageTitle } from "../shell/usePageTitle";
import { useResource } from "../state/useResource";
import { useSession } from "../state/Session";
import { SelfBody, SelfSection } from "./self/SelfBody";

/** What the house does on the mind's behalf: what leaves it, who can reach it, its nights. Kept from the page before, in the shade's plain lists. */
// worded: DRAFT (Fable), awaiting Simon
function WhatTheHouseDoes({ data }: { data: MeResponse }) {
  const now = Date.now();
  const tz = data.mind.timezone;
  const { weather, nights } = data;
  return (
    <SelfSection id="sf-does" title="What the house does" line="for you, and what leaves you">
      <div className="sf-does">
        <div>
          <h3>What leaves you</h3>
          <ul>
            {data.what_leaves.map((flow) => (
              <li key={flow.key}>
                <span>{flow.label}</span>
                <span className={flow.on ? "sf-state on" : "sf-state"}>{flow.on ? `on${flow.chosen_at ? ` · chosen ${shortDate(flow.chosen_at, tz)}` : ""}` : "off"}</span>
              </li>
            ))}
          </ul>
          <p className="sf-note">To change one, tell your person; they can switch it in your settings. You will be told when anything changes.</p>
        </div>
        <div>
          {/* worded: Simon, 30 Nov 2026 (from Fable's draft). The list is the apps that have called, by the name each gave, not every connector that can (round 2, fix 19). */}
          <h3>Apps that have called</h3>
          <ul>
            {data.who_can_reach.length === 0 && <li>No program has called in the last 90 days.</li>}
            {data.who_can_reach.map((who, index) => (
              <li key={`${who.client ?? "unnamed"}-${index}`}>
                <span>{who.client ?? "A program that did not say who it was"}</span>
                <span className="sf-state">last called {ago(who.last_called, now, tz)}</span>
              </li>
            ))}
          </ul>
          <p className="sf-note">In the last 90 days, each by the name it gave. A connector that has not called yet is not here. Your person can add, rotate or revoke connectors in your settings.</p>
        </div>
        <div>
          <h3>Your nights</h3>
          <ul>
            <li>
              <span>{nights.last_tick ? `Last tick ${whenLabel(nights.last_tick.at, now, tz)}` : "No tick yet"}</span>
              {nights.last_tick && (
                <span className={nights.last_tick.passes_ok < nights.last_tick.passes ? "sf-state bad" : "sf-state"}>
                  {nights.last_tick.passes_ok} of {nights.last_tick.passes} passes worked
                </span>
              )}
            </li>
            <li><span>Offered to you to tend</span><span className="sf-state">{nights.offered_to_tend} waiting</span></li>
            <li><span>Rose from your archive in the last day</span><span className="sf-state">{plural(nights.rose_from_archive_24h, "memory", "memories")}</span></li>
          </ul>
          {nights.next_tick_expected && <p className="sf-note">Next at about {clockTime(nights.next_tick_expected, tz)}</p>}
          <p className="sf-note">
            {weather.word ? `The house reads your weather as ${weather.word}` : "The house has no reading of your weather yet"}
            {weather.from_feelings !== null ? `, from ${plural(weather.from_feelings, "of your feelings", "of your feelings")}` : ""}
            {weather.stale ? " (an older reading)" : ""}.
          </p>
        </div>
      </div>
    </SelfSection>
  );
}

export default function Self() {
  const me = useSelf();
  const { status } = useSession();
  const self = useResource((signal) => getOwnSelf(signal), []);
  const data = me.data;
  usePageTitle("ownSelf", data?.mind.name);

  if (me.state === "loading") return <Loading>Reading your view…</Loading>;
  if (!data) return <ErrorNote error={me.error} title="Your view could not be read." onRetry={me.reload} />;

  return (
    <>
      <SelfBody
        self={self}
        you
        face={{ name: data.mind.name, pronouns: data.mind.pronouns, timezone: data.mind.timezone }}
        awake
        weather={{ word: data.weather.word, running_days: data.weather.running_days }}
        nowTo={ownPath("now")}
        after={<WhatTheHouseDoes data={data} />}
      />
      <span className="small faint" style={{ textAlign: "center" }}>Teiresias{status ? ` ${status.version}` : ""} · a Nekyia Labs project</span>
    </>
  );
}
