/**
 * The Lab, "Landing" tab: exactly what an arrival tool handed the mind, and what each part was made from.
 * A kept landing is shown word for word, as text; a preview shows what the tool would hand the mind right now,
 * labelled plainly as a preview that changes nothing. The mind's words are only ever put on the page as text.
 */

import "../panels.css";
import { Link } from "react-router-dom";
import { Button, Card, Chip, EmptyNote, ErrorNote, Label, Loading, Note, Table } from "../../kit";
import type { HomeCardOk } from "../../lib/types";
import { getLandingEntry, getLandingList, getLandingPreview } from "../../lib/views/calls";
import {
  LANDING_TOOLS, PREVIEW_PLAINLY, PREVIEW_WEATHER_WORDS, RISING_FRESH_DRAW, landingRequest, selectionOf, selectionParams, shownLabel, sizeLabel, textLines, toolWords,
  type LandingEntry, type LandingList, type LandingPreview, type LandingSection, type LandingSelection, type LandingTool, type NotShown,
} from "../../lib/views/landing";
import { whenLabel } from "../../lib/views/units";
import { LANDING_KEYS } from "../../lib/views/floor";
import { useRoster } from "../../state/Roster";
import { useResource } from "../../state/useResource";
import { CopyButton } from "../CopyButton";
import { useSectionLink, useSectionParams } from "../floor/useSectionParams";

type Shown = { kind: "entry"; entry: LandingEntry } | { kind: "preview"; preview: LandingPreview } | null;

export function LandingBody({ card }: { card: HomeCardOk }) {
  const [params, setParams] = useSectionParams(LANDING_KEYS);
  const { nowMs } = useRoster();
  const tz = card.mind.timezone;
  const name = card.mind.name;
  const sel = selectionOf(params);

  const list = useResource((signal) => getLandingList(card.slug, signal), [card.slug]);
  const request = landingRequest(sel, list.data?.last ?? null);
  // With nothing asked for by number, the page needs the list first to know the last landing of the tool.
  const waiting = !sel.preview && sel.id === null && list.state === "loading";
  const key = waiting ? "wait" : request ? JSON.stringify(request) : "none";

  const shown = useResource<Shown>(async (signal) => {
    if (key === "wait" || key === "none" || !request) return null;
    if (sel.preview) {
      const preview = await getLandingPreview(card.slug, sel.tool, signal);
      return preview ? { kind: "preview", preview } : null;
    }
    const entry = await getLandingEntry(card.slug, Number(request.id), signal);
    return entry ? { kind: "entry", entry } : null;
  }, [card.slug, key]);

  const choose = (next: Partial<LandingSelection>): void => setParams(selectionParams({ ...sel, ...next }));
  const last = list.data?.last[sel.tool] ?? null;

  return (
    <>
      <div className="row" style={{ gap: 10 }}>
        <div className="tabs" role="group" aria-label="Which arrival tool">
          {LANDING_TOOLS.map((tool) => (
            <button key={tool} type="button" className="chip chipbtn" aria-pressed={sel.tool === tool} onClick={() => choose({ tool, id: null, preview: false })}>
              {tool}
            </button>
          ))}
        </div>
        <span className="small faint">
          {sel.preview
            ? "a preview, drawn just now"
            : shown.data?.kind === "entry"
              ? `${whenLabel(shown.data.entry.at, nowMs, tz)}${shown.data.entry.client ? ` · ${shown.data.entry.client}` : ""}`
              : last
                ? `last called ${whenLabel(last.at, nowMs, tz)}${last.client ? ` · ${last.client}` : ""}`
                : `${name} has not called ${toolWords(sel.tool)} yet`}
        </span>
        <span style={{ flex: "1 1 auto" }} />
        <Button small onClick={() => (sel.preview ? shown.reload() : choose({ preview: true, id: null }))} disabled={shown.reloading && sel.preview}>
          {sel.preview ? "Preview again" : "Preview now"}
        </Button>
        <span className="small faint">a preview never counts as a landing</span>
      </div>

      {list.state === "error" && <ErrorNote error={list.error} title="The kept landings could not be read." onRetry={list.reload} />}

      {sel.preview && (
        <Note tone="blue" role="status">
          <strong>{shown.data?.kind === "preview" && shown.data.preview.note ? shown.data.preview.note : PREVIEW_PLAINLY}</strong> {RISING_FRESH_DRAW} {PREVIEW_WEATHER_WORDS}
        </Note>
      )}

      {(shown.state === "loading" || waiting) && <Loading>{sel.preview ? "Drawing a preview…" : "Reading the landing…"}</Loading>}
      {shown.state === "error" && !waiting && <ErrorNote error={shown.error} title={sel.preview ? "The preview could not be drawn." : "That landing could not be read."} onRetry={shown.reload} />}
      {shown.state === "ready" && !shown.data && !waiting && list.state !== "error" && (
        <EmptyNote
          title={`No ${toolWords(sel.tool)} landing is kept yet.`}
          action={<Button small onClick={() => choose({ preview: true, id: null })}>Preview now</Button>}
        >
          {name} has not called {sel.tool} since landings began to be kept (the last {list.data?.keep ?? 50} are kept). A preview shows what it would hand {name} now.
        </EmptyNote>
      )}
      {shown.data && <Landed name={name} shown={shown.data} />}

      <Recent card={card} selectedId={sel.preview ? null : shown.data?.kind === "entry" ? shown.data.entry.id : null} list={list.data} nowMs={nowMs} tz={tz} />
    </>
  );
}

function Landed({ name, shown }: { name: string; shown: Exclude<Shown, null> }) {
  const body = shown.kind === "entry" ? shown.entry : shown.preview;
  const preview = shown.kind === "preview";
  const lines = textLines(body.text);
  return (
    <div className="landing-split">
      <Card className="main-card" aria-label={preview ? `What ${name} would receive right now` : `What ${name} received, word for word`}>
        <div className="between pad" style={{ borderBottom: "1px solid var(--line)" }}>
          <Label>{preview ? `What ${name} would receive now` : `What ${name} received, word for word`}</Label>
          <span className="row" style={{ gap: 8 }}>
            {preview && <Chip tone="amber">preview</Chip>}
            <Chip>{sizeLabel(body.chars, body.approx_tokens)}</Chip>
            <CopyButton value={body.text} what="the landing text" />
          </span>
        </div>
        {shown.kind === "entry" && shown.entry.truncated && (
          <div className="pad"><Note tone="amber">The kept text was cut at its limit: {shown.entry.chars.toLocaleString("en-GB")} characters were handed over, and the start of them is shown.</Note></div>
        )}
        <pre className="landing-text" tabIndex={0} aria-label="The landing text">
          {lines.map((line, i) => (
            <span key={i}>
              {line.map((piece, j) => (piece.kind === "plain" ? piece.text : <span key={j} className={piece.kind}>{piece.text}</span>))}
              {i < lines.length - 1 ? "\n" : ""}
            </span>
          ))}
        </pre>
      </Card>
      <Built sections={body.sections} notShown={body.not_shown} preview={preview} />
    </div>
  );
}

function Built({ sections, notShown, preview }: { sections: LandingSection[]; notShown: NotShown[]; preview: boolean }) {
  return (
    <Card flush className="side-card" aria-label="How it was built">
      <div style={{ padding: "14px 16px 6px" }}><Label>How it was built</Label></div>
      {sections.length === 0 && <div className="built"><span className="small muted">No section notes were kept for this landing.</span></div>}
      {sections.map((s) => (
        <div key={s.key} className="built">
          <div className="between"><span style={{ fontWeight: 500 }}>{s.name}</span><span className="mono small muted">{shownLabel(s)}</span></div>
          {s.from && <span className="small muted">{s.from}</span>}
          <span className="small faint">{s.left_out ?? "Nothing left out."} · {s.chars.toLocaleString("en-GB")} characters</span>
        </div>
      ))}
      <div className="built" style={{ gap: 6, padding: "14px 16px" }}>
        <Label>Not shown, and why</Label>
        {notShown.length === 0 && <span className="small muted">Nothing was missing{preview ? " from this preview" : " from this landing"}.</span>}
        {notShown.map((n) => <span key={n.name} className="small muted"><strong style={{ fontWeight: 500 }}>{n.name}.</strong> {n.why}</span>)}
      </div>
    </Card>
  );
}

function Recent({ card, selectedId, list, nowMs, tz }: { card: HomeCardOk; selectedId: number | null; list: LandingList | null; nowMs: number; tz: string }) {
  const rows = list?.recent ?? [];
  const linkTo = useSectionLink(LANDING_KEYS);
  return (
    <Card flush aria-labelledby="hist">
      <div className="card-head">
        <Label id="hist">Recent landings</Label>
        <span className="small faint">choose one to see exactly what {card.mind.name} got then</span>
      </div>
      {rows.length === 0 ? (
        <div className="pad"><span className="small muted">No landing has been kept yet. The last {list?.keep ?? 50} are kept from now on.</span></div>
      ) : (
        <Table caption="Recent landings">
          <thead><tr><th>When</th><th>Tool</th><th>From</th><th>Size</th><th>Sections</th></tr></thead>
          <tbody>
            {rows.map((r) => {
              const tool: LandingTool = r.tool === "ritual_ground" ? "ritual_ground" : "ritual_orient";
              return (
                <tr key={r.id} className={r.id === selectedId ? "current" : undefined}>
                  <td className="m">
                    <Link className="rowlink" to={linkTo(selectionParams({ tool, id: r.id, preview: false }))} aria-current={r.id === selectedId ? "true" : undefined}>
                      {whenLabel(r.at, nowMs, tz)}
                    </Link>
                  </td>
                  <td className="mono">{r.tool}</td>
                  <td className="muted">{r.client ?? "unnamed"}</td>
                  <td className="m">{r.chars.toLocaleString("en-GB")} chars</td>
                  <td className="muted small">{r.sections}{r.longest_section ? ` · ${r.longest_section} was the longest` : ""}</td>
                </tr>
              );
            })}
          </tbody>
        </Table>
      )}
    </Card>
  );
}
