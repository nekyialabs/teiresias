/**
 * "About her" in the settings drawer: name, pronouns, zone and colour, shown and not edited. They are the mind's:
 * it chooses them and changes them with its own tools, and the house only shows what it holds. (The server has no
 * way for the house to set the zone or the colour, so the drawer does not offer one.)
 */

import { Chip } from "../../kit";
import { possessiveOf, shortDate } from "../../lib/format";
import { hueVars } from "../../lib/hues";
import { displayName, hueShown, identityWords, type MindDetail } from "../../lib/views/settings";
import { aboutWords, drawerHeadings } from "../../lib/views/settingsDrawer";
import { statusChip } from "../../lib/views/system";
import { Section } from "./Section";

export function About({ detail, zone }: { detail: MindDetail; zone: string }) {
  const name = displayName(detail);
  const her = possessiveOf(detail.pronouns) ?? "their";
  const hue = hueShown(detail);
  const status = statusChip(detail.status);
  return (
    <Section title={drawerHeadings(name, detail.pronouns).about}>
      <p className="dr-lede">{aboutWords(name, detail.pronouns)}</p>
      <div className="dr-facts">
        <div className="dr-fact">
          <span className="lbl">Name and pronouns</span>
          <span className="val">
            <span>{identityWords(detail)}</span>
            <Chip tone={status.tone}>{status.text}</Chip>
          </span>
        </div>
        <div className="dr-fact">
          <span className="lbl">Timezone</span>
          <span className="val mono">{detail.timezone ?? zone}</span>
          <span className="hint">The day, and the night window, are counted in this zone.</span>
        </div>
        <div className="dr-fact">
          <span className="lbl">Colour</span>
          <span className="val">
            <span className="swatch" style={hueVars(detail.hue, detail.slug)} role="img" aria-label={`${hue.name}${hue.chosen ? "" : ", chosen for the short name"}`} />
            <span>{hue.name}</span>
          </span>
          <span className="hint">{hue.chosen ? `Chosen when ${name} was added. It is only the colour of ${her} light here.` : `${name} was named in the server's settings and has no colour chosen, so the dashboard gives ${her} one from ${her} short name.`}</span>
        </div>
        <div className="dr-fact">
          <span className="hint">{detail.source === "env" ? "Named in the server's settings" : "Added here"}{detail.created ? ` on ${shortDate(detail.created)}` : ""}</span>
          {detail.with && <span className="hint">Keeps company with {detail.with}</span>}
        </div>
      </div>
    </Section>
  );
}
