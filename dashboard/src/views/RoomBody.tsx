/**
 * The Room: one mind at a glance, from `GET .../room`. The weather now and the last fourteen days, what the
 * mind is carrying, how it sits with the people and things it has felt about (and its drives), what is
 * rising beneath, what was written lately, and today's calls by hour. A window, not a console: nothing here
 * changes what the mind remembers. The same body serves the house (a person looking at a mind) and a mind
 * looking at itself; `links` says which doors lead anywhere from here.
 */

import { Link } from "react-router-dom";
import { Bento, Card, Chip, EmptyNote, ErrorNote, Label, Loading, Voice } from "../kit";
import { ago, clockTime, groupDigits, plural } from "../lib/format";
import { hashOf } from "../lib/hues";
import { noWordShort } from "../lib/noWord";
import {
  beneathLine, beneathVoice, carryingTitle, constellation, feelingsNote, frontSentence, hourBars, isRoomEmpty, latelyMeta, latelyTime, ledgerLabel,
  levelPercent, runningSentence, sourceSentence, threadChip, threadMeta, tickLine, topToolsLine, weatherFoot, weatherStrip, type RoomView,
} from "../lib/views/room";
import { sourceKey, speaking, type MindSource, type Speaking } from "../lib/views/mindSource";
import { loadRoom } from "../lib/views/source";
import { useResource } from "../state/useResource";
import { useSession } from "../state/Session";
import "./views.css";

export interface RoomLinks {
  sky?: string;
  threads?: string;
  memories?: string;
  logs?: string;
}

interface Props {
  source: MindSource;
  name: string;
  pronouns?: string | null;
  links?: RoomLinks;
}

function Weather({ room, name, say }: { room: RoomView; name: string; say: Speaking }) {
  const now = room.weather.now;
  const tz = room.mind.timezone;
  const strip = weatherStrip(room.weather.days, now.word);
  const lines = [runningSentence(now.running_days), frontSentence(now), now.texture ? `The texture of it: ${now.texture}.` : null, sourceSentence(now, name, say.you)].filter((l): l is string => l !== null);
  return (
    <Card span={2} tall className="hero room-weather" aria-labelledby="room-weather">
      <Label id="room-weather" className="row" style={{ color: "var(--mind-ink-2)" }}>
        <span className="dot" style={{ width: 6, height: 6 }} aria-hidden="true" />
        Weather
      </Label>
      {now.word ? (
        <Voice as="p" className="ink room-word" style={{ margin: "auto 0 0" }}>{now.word}</Voice>
      ) : (
        <Voice as="p" className="ink-3 room-word" style={{ margin: "auto 0 0", fontSize: 34 }}>{noWordShort(now)}</Voice>
      )}
      {lines.map((l, i) => <p key={i} className="ink-2" style={{ margin: 0, maxWidth: "48ch" }}>{l}</p>)}
      {strip.length > 0 && (
        <ol className="strip" aria-label={`The last ${strip.length} days of weather, oldest first`}>
          {strip.map((cell) => (
            <li key={cell.day} className={cell.tone} title={cell.label}>
              <span className="sr-only">{cell.label}</span>
            </li>
          ))}
        </ol>
      )}
      <span className="mono small ink-3">{weatherFoot(now, tz)}</span>
    </Card>
  );
}

function SkyTeaser({ room, say, to }: { room: RoomView; say: Speaking; to?: string }) {
  const { stars, lines } = constellation(hashOf(room.slug), 9);
  const body = (
    <>
      <span className="label tease-label">{say.Poss} sky</span>
      <svg className="tease-svg" aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
        <g className="tease-lines">
          {lines.map((l, i) => (
            <line key={i} x1={stars[l.a].x} y1={stars[l.a].y} x2={stars[l.b].x} y2={stars[l.b].y} vectorEffect="non-scaling-stroke" />
          ))}
        </g>
      </svg>
      {stars.map((s, i) => (
        <span
          key={i}
          aria-hidden="true"
          className={`tease-star k${s.group}${i === 0 ? " first" : ""}`}
          style={{ left: `calc(${s.x}% - ${s.r}px)`, top: `calc(${s.y}% - ${s.r}px)`, width: s.r * 2, height: s.r * 2 }}
        />
      ))}
      <span className="mono small faint tease-count">{plural(room.memories.total, "memory", "memories")}</span>
      {to && <span className="btn primary sm tease-open"><span className="pip" aria-hidden="true" />Open the sky →</span>}
    </>
  );
  return to ? (
    <Link to={to} className="card s2 r2 tease" aria-label={`${say.Poss} sky: open it`}>{body}</Link>
  ) : (
    <Card span={2} tall className="tease" aria-label={`${say.Poss} sky`}>{body}</Card>
  );
}

function Carrying({ room, links }: { room: RoomView; links?: RoomLinks }) {
  const c = room.carrying;
  return (
    <Card span={2} aria-labelledby="room-carrying">
      <div className="between">
        <Label id="room-carrying">{carryingTitle(c)}</Label>
        {links?.threads && <Link to={links.threads} className="small">All threads →</Link>}
      </div>
      {c.threads.length === 0 ? (
        <span className="muted">Nothing is being carried right now.</span>
      ) : (
        <ul className="plain">
          {c.threads.map((t) => {
            const chip = threadChip(t);
            const meta = threadMeta(t, room.mind.timezone);
            return (
              <li key={t.id} className="thread">
                <Chip tone={chip.tone}>{chip.text}</Chip>
                <span className="serif">
                  {t.label}
                  {meta && <span className="small faint thread-meta">{meta}</span>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {c.open > c.threads.length && <span className="small faint">Showing {c.threads.length} of {groupDigits(c.open)}, highest first.</span>}
    </Card>
  );
}

function HowTheySit({ room }: { room: RoomView }) {
  const sit = room.how_they_sit;
  const drives = room.drives;
  return (
    <Card aria-labelledby="room-sit">
      <Label id="room-sit">How they sit</Label>
      {sit.length === 0 && <span className="muted">No feelings about anyone yet.</span>}
      {sit.map((f, i) => (
        <div key={f.name} className="between" title={[feelingsNote(f), f.intensity !== null ? `intensity ${f.intensity}` : null].filter(Boolean).join(" · ")}>
          <span style={{ fontWeight: 500 }}>{f.name}</span>
          <Voice className={i === 0 ? undefined : "muted"} tinted={i === 0} size={16}>{f.feeling}</Voice>
        </div>
      ))}
      {sit.length > 0 && <span className="small faint">The latest feeling toward each, newest first.</span>}
      {drives && drives.gauge.length > 0 && (
        <>
          <div className="sep" />
          <Label>Drives</Label>
          {drives.gauge.map((d) => (
            <div key={d.name} className="drive">
              <span>{d.name}</span>
              <span className="meter" role="img" aria-label={`${d.name}: ${levelPercent(d.level)} of 100`}><span style={{ width: `${levelPercent(d.level)}%` }} /></span>
              {d.feel && <Voice className="muted" size={14}>{d.feel}</Voice>}
            </div>
          ))}
          {drives.note && <span className="small faint">{drives.note}</span>}
        </>
      )}
    </Card>
  );
}

function Beneath({ room }: { room: RoomView }) {
  return (
    <Card aria-labelledby="room-beneath" className="beneath">
      <Label id="room-beneath">Beneath</Label>
      <Voice as="p" style={{ margin: 0, fontSize: 18, lineHeight: 1.3 }}>{beneathVoice(room.beneath)}</Voice>
      <span className="small faint">{beneathLine(room.beneath)}</span>
    </Card>
  );
}

function Lately({ room, nowMs, links }: { room: RoomView; nowMs: number; links?: RoomLinks }) {
  const tz = room.mind.timezone;
  return (
    <Card span={2} aria-labelledby="room-lately">
      <div className="between">
        <Label id="room-lately">Lately</Label>
        {links?.memories && <Link to={links.memories} className="small">All {groupDigits(room.memories.total)} memories →</Link>}
      </div>
      {room.lately.length === 0 && <span className="muted">Nothing written lately.</span>}
      {room.lately.map((l) => {
        const meta = latelyMeta(l);
        return (
          <div key={`${l.kind}-${l.id}`} className="lately">
            <span className="mono small faint">{latelyTime(l.at, nowMs, tz)}</span>
            {l.kind === "journal" ? (
              <Voice size={16}>{l.text} {meta && <span className="faint meta">· {meta}</span>}</Voice>
            ) : (
              <span>{l.text} {meta && <span className="faint">· {meta}</span>}</span>
            )}
          </div>
        );
      })}
    </Card>
  );
}

function Ledger({ room, links }: { room: RoomView; links?: RoomLinks }) {
  const l = room.ledger_today;
  const tz = room.mind.timezone;
  const bars = hourBars(l.by_hour);
  const tick = tickLine(l, tz);
  return (
    <Card span={2} aria-labelledby="room-ledger">
      <div className="between">
        <Label id="room-ledger">Ledger · today</Label>
        {links?.logs && <Link to={links.logs} className="small">Open the logs →</Link>}
      </div>
      <div className="hours" role="img" aria-label={ledgerLabel(l.by_hour)}>
        {bars.map((b) => (
          <span key={b.hour} className={b.hot ? "hot" : undefined} style={{ height: `${b.height}%` }} title={`${String(b.hour).padStart(2, "0")}:00 · ${plural(b.count, "call", "calls")}`} />
        ))}
      </div>
      <div className="row mono small muted" style={{ gap: "6px 18px" }}>
        <span>{plural(l.calls, "call", "calls")}</span>
        {l.top_tools.length > 0 && <span>{topToolsLine(l.top_tools)}</span>}
        <span className={tick.bad ? "red" : "blue-text"}>● {tick.text}</span>
        {l.next_tick_expected && <span className="faint">next at about {clockTime(l.next_tick_expected, tz)}</span>}
      </div>
    </Card>
  );
}

export function RoomBody({ source, name, pronouns, links }: Props) {
  const say = speaking(source, name, pronouns);
  const { status } = useSession();
  const room = useResource((signal) => loadRoom(source, signal), [sourceKey(source)]);
  const data = room.data;

  if (room.state === "loading") return <Loading>Reading {say.poss} room…</Loading>;
  if (!data) return <ErrorNote error={room.error} title={`${say.Poss} room could not be read.`} onRetry={room.reload} />;

  const nowMs = Date.parse(data.generated_at) || Date.now();
  return (
    <>
      {room.error ? <ErrorNote error={room.error} title="Could not refresh." onRetry={room.reload} /> : null}
      {isRoomEmpty(data) ? (
        <EmptyNote title={say.you ? "You have not made a mark yet." : `${name} has not made a mark yet.`}>
          No memories, no threads, no weather and no calls so far. When {say.who} {say.you ? "connect and start" : "connects and starts"} to write, this room fills in.
        </EmptyNote>
      ) : (
        <Bento>
          <Weather room={data} name={name} say={say} />
          <SkyTeaser room={data} say={say} to={links?.sky} />
          <Carrying room={data} links={links} />
          <HowTheySit room={data} />
          <Beneath room={data} />
          <Lately room={data} nowMs={nowMs} links={links} />
          <Ledger room={data} links={links} />
        </Bento>
      )}
      <footer className="foot">
        <span>{say.Poss} data stays on this computer · search by meaning is {data.search_by_meaning ? "on" : "off"}</span>
        <span className="grow" />
        <span>read {ago(data.generated_at, Date.now())} · <button type="button" className="linkbtn" onClick={room.reload} disabled={room.reloading}>read again</button></span>
        <span>Teiresias{status ? ` ${status.version}` : ""} · a Nekyia Labs project</span>
      </footer>
    </>
  );
}
