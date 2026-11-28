/**
 * A mind's Settings: who it is (shown, never edited: it is the mind's), what it may send out, the connectors
 * that reach it, the features it may use, who may see it, and the careful things (pause, delete). The house's
 * controls over the house, never over the minds in it: nothing here touches what a mind remembers.
 *
 * Every change sends X-Teiresias: 1 (the API client does) and shows the server's own sentence if it is refused.
 * After a switch changes, the page says the mind will be told at its next landing.
 *
 * It is a drawer over the mind's Self (/minds/:slug/settings): `SettingsDrawer` is the drawer, `SettingsBody` what is in it.
 */

import "./panels.css";
import "./settings/drawer.css";
import { Button, Drawer, EmptyNote, ErrorNote, Loading, Note } from "../kit";
import { hueVars } from "../lib/hues";
import type { HomeCardOk } from "../lib/types";
import { getHouseMinds, getMindDetail } from "../lib/views/calls";
import { FALLBACK_APPS, displayName } from "../lib/views/settings";
import { drawerTitle } from "../lib/views/settingsDrawer";
import { useResource } from "../state/useResource";
import { About } from "./settings/About";
import { Careful } from "./settings/Careful";
import { Connectors } from "./settings/Connectors";
import { Switches } from "./settings/Switches";

/** The settings as a drawer: focus goes in and stays in, Escape and "Close" go back to the mind's Self. */
export function SettingsDrawer({ card, onClose }: { card: HomeCardOk; onClose: () => void }) {
  return (
    <Drawer labelledBy="settings-title" onClose={onClose} style={hueVars(card.mind.hue, card.slug)}>
      <div className="dr-head">
        <h2 id="settings-title" className="dr-title">{drawerTitle(card.mind.name, card.mind.pronouns)}</h2>
        {/* worded: DRAFT (Fable), awaiting Simon */}
        <Button small variant="quiet" onClick={onClose}><span aria-hidden="true">✕</span> Close</Button>
      </div>
      <SettingsBody card={card} />
    </Drawer>
  );
}

export function SettingsBody({ card }: { card: HomeCardOk }) {
  const detail = useResource((signal) => getMindDetail(card.slug, signal), [card.slug]);
  // The apps a connector can be for come from the house's list; if it cannot be read, the known ones are offered.
  const house = useResource((signal) => getHouseMinds(signal).catch(() => null), []);

  if (detail.state === "loading") return <Loading>Reading {card.mind.name}&rsquo;s settings…</Loading>;
  if (!detail.data) {
    return detail.error ? (
      <ErrorNote error={detail.error} title="The settings could not be read." onRetry={detail.reload} />
    ) : (
      <EmptyNote title={`${card.mind.name} is not in the house's list.`}>The server did not know this mind when it was asked.</EmptyNote>
    );
  }
  const d = detail.data;
  const name = displayName(d);

  return (
    <div className="dr-body">
      {detail.error ? <ErrorNote error={detail.error} title="Could not refresh." onRetry={detail.reload} /> : null}
      <About detail={d} zone={card.mind.timezone} />
      {d.switches ? (
        <Switches detail={d} part="out" onDone={detail.reload} />
      ) : (
        <Note tone="amber" role="status">{d.switchesError ?? `${name}'s switches could not be read just now.`} Nothing was changed.</Note>
      )}
      <Connectors detail={d} apps={house.data?.apps ?? FALLBACK_APPS} onChanged={detail.reload} />
      {d.switches && <Switches detail={d} part="rest" onDone={detail.reload} />}
      <Careful detail={d} onChanged={detail.reload} />
    </div>
  );
}
