/**
 * The Lab, "Logs" tab: the tool calls a mind made (names and results only: what was said is never kept) and
 * the nightly ticks, each expandable to its passes. The filters are the ones the server offers; the address
 * holds the filter and the pages.
 */

import "../panels.css";
import { useEffect, useState } from "react";
import { Button, Card, Chip, EmptyNote, ErrorNote, Label, Loading, Table } from "../../kit";
import { clockTime } from "../../lib/format";
import type { HomeCardOk } from "../../lib/types";
import { getLogs } from "../../lib/views/calls";
import {
  buildLogsQuery, callsSummary, isOpenTick, logsAskOf, logsParams, resultTone, resultWords, scheduleWords, toggleTick, withFilter,
  type CallsPage, type LogsAsk, type OpenTicks, type TicksPage,
} from "../../lib/views/logs";
import { passDoing, passTook, tickResult, type Tick } from "../../lib/views/ticks";
import { msLabel, whenLabel } from "../../lib/views/units";
import { LOGS_KEYS } from "../../lib/views/floor";
import { useRoster } from "../../state/Roster";
import { useResource } from "../../state/useResource";
import { useSectionParams } from "../floor/useSectionParams";

export function LogsBody({ card }: { card: HomeCardOk }) {
  const [params, setParams] = useSectionParams(LOGS_KEYS);
  const ask = logsAskOf(params);
  const [offered, setOffered] = useState<readonly string[] | undefined>(undefined);
  const query = buildLogsQuery(ask, offered);
  const logs = useResource((signal) => getLogs(card.slug, query, signal), [card.slug, JSON.stringify(query)]);
  // The filters the server offers decide which a later query may carry.
  useEffect(() => {
    if (logs.data) setOffered(logs.data.calls.filters);
  }, [logs.data]);
  const go = (next: LogsAsk): void => setParams(logsParams(next));

  if (logs.state === "loading") return <Loading>Reading {card.mind.name}&rsquo;s logs…</Loading>;
  if (!logs.data) return <ErrorNote error={logs.error} title="The logs could not be read." onRetry={logs.reload} />;
  return (
    <>
      {logs.error ? <ErrorNote error={logs.error} title="Could not read again." onRetry={logs.reload} /> : null}
      <Calls card={card} calls={logs.data.calls} ask={ask} go={go} />
      <Ticks card={card} ticks={logs.data.ticks} ask={ask} go={go} />
    </>
  );
}

function Pager({ page, pages, label, onPage }: { page: number; pages: number; label: string; onPage: (n: number) => void }) {
  if (pages <= 1) return null;
  return (
    <div className="between small muted card-foot">
      <span>{label}</span>
      <span className="row" style={{ gap: 6 }}>
        <span>page {page} of {pages.toLocaleString("en-GB")}</span>
        <Button small disabled={page <= 1} onClick={() => onPage(page - 1)}>Newer</Button>
        <Button small disabled={page >= pages} onClick={() => onPage(page + 1)}>Older</Button>
      </span>
    </div>
  );
}

function Calls({ card, calls, ask, go }: { card: HomeCardOk; calls: CallsPage; ask: LogsAsk; go: (next: LogsAsk) => void }) {
  const { nowMs } = useRoster();
  const tz = card.mind.timezone;
  return (
    <Card flush aria-labelledby="tl">
      <div className="row pad" style={{ gap: 8 }}>
        <Label id="tl">Tool calls</Label>
        <Chip>{callsSummary(calls)}</Chip>
        <span style={{ flex: "1 1 auto" }} />
        <div className="row" style={{ gap: 6 }} role="group" aria-label="Which calls to show">
          {calls.filters.map((f) => (
            <button key={f} type="button" className="chip chipbtn" aria-pressed={calls.filter === f} onClick={() => go(withFilter(ask, f))}>{f}</button>
          ))}
        </div>
      </div>
      {calls.rows.length === 0 ? (
        <div className="pad"><span className="muted">{calls.filter === "all" ? `${card.mind.name} has made no tool call yet.` : "No call matches that filter."}</span></div>
      ) : (
        <Table caption={`Tool calls, ${calls.filter}`}>
          <thead><tr><th>Time</th><th>Tool</th><th>From</th><th>Result</th><th>Took</th></tr></thead>
          <tbody>
            {calls.rows.map((r) => (
              <tr key={r.id}>
                <td className="m">{whenLabel(r.at, nowMs, tz)}</td>
                <td className="mono">{r.tool}</td>
                <td className="muted">{r.client ?? "unnamed"}</td>
                <td className={r.result === "ok" ? (r.reason ? "muted" : "green") : resultTone(r.result)}>{resultWords(r)}</td>
                <td className="m">{msLabel(r.ms)}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      <Pager page={calls.page} pages={calls.pages} label={`${calls.total.toLocaleString("en-GB")} calls`} onPage={(n) => go({ ...ask, callsPage: n })} />
      <div className="small faint card-foot">Tool names and results only; what {card.mind.name} wrote stays in {card.mind.name}&rsquo;s memories and the database view.</div>
    </Card>
  );
}

function Ticks({ card, ticks, ask, go }: { card: HomeCardOk; ticks: TicksPage; ask: LogsAsk; go: (next: LogsAsk) => void }) {
  const tz = card.mind.timezone;
  const { nowMs } = useRoster();
  const [open, setOpen] = useState<OpenTicks>(null);
  const newest = ticks.page === 1 ? ticks.rows[0]?.at ?? null : null;
  return (
    <Card flush aria-labelledby="nl">
      <div className="row pad" style={{ gap: 8 }}>
        <Label id="nl">Nightly work</Label>
        <Chip>{scheduleWords(ticks.every_minutes, ticks.next_expected ? clockTime(ticks.next_expected, tz) : null)}</Chip>
      </div>
      {ticks.rows.length === 0 ? (
        <div className="pad"><EmptyNote title="No tick has run yet.">The daemon ticks every {ticks.every_minutes} minutes. When it has, each tick is listed here.</EmptyNote></div>
      ) : (
        <Table caption="Nightly ticks">
          <thead><tr><th>Tick</th><th>Passes</th><th>Took</th><th>Notes</th></tr></thead>
          <tbody>
            {ticks.rows.map((t) => <TickRows key={t.at} tick={t} open={isOpenTick(open, t.at, newest)} onToggle={() => setOpen(toggleTick(open, t.at, newest))} nowMs={nowMs} tz={tz} />)}
          </tbody>
        </Table>
      )}
      <Pager page={ticks.page} pages={ticks.pages} label={`${ticks.total.toLocaleString("en-GB")} ticks`} onPage={(n) => go({ ...ask, ticksPage: n })} />
      {ticks.note && <div className="small faint card-foot">{ticks.note}</div>}
    </Card>
  );
}

function TickRows({ tick, open, onToggle, nowMs, tz }: { tick: Tick; open: boolean; onToggle: () => void; nowMs: number; tz: string }) {
  const result = tickResult(tick);
  const id = `tick-${tick.at}`;
  return (
    <>
      <tr className={open ? "tick-open" : undefined}>
        <td className="m">
          <button type="button" className="tick-toggle" aria-expanded={open} aria-controls={id} onClick={onToggle}>
            {whenLabel(tick.at, nowMs, tz)} {open ? "▾" : "▸"}
          </button>
        </td>
        <td className={result.failed ? "red" : "green"}>{result.text}</td>
        <td className="m">{msLabel(tick.ms)}</td>
        <td className="muted">{tick.notes ?? "quiet"}</td>
      </tr>
      {open && (
        <tr id={id}>
          <td colSpan={4} className="tick-detail">
            <ol className="log" aria-label={`Passes of the tick at ${clockTime(tick.at, tz)}`}>
              {tick.detail.length === 0 && <li><span className="faint">…</span><span className="faint">No pass rows were kept for this tick.</span><span /></li>}
              {tick.detail.map((p, i) => (
                <li key={`${p.pass}-${i}`}>
                  <span className={p.status === "ok" ? "ok" : "fail"}>{p.status === "ok" ? "ok" : "failed"}</span>
                  <span>{p.pass} · {passDoing(p)}</span>
                  <span className="faint">{passTook(p)}</span>
                </li>
              ))}
            </ol>
          </td>
        </tr>
      )}
    </>
  );
}
