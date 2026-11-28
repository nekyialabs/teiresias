/**
 * The house's rooms (/system): the house itself, in sections with their names in the margin. The version and whether a
 * newer one is out (the house only looks; taking an update is always the person's call), the server's health, signing in,
 * the minds it holds (including a registry it could not read), what an interrupted start left over, and the audit log of
 * every change the house has made. Controls over the house, never over the minds in it: nothing here reads or changes
 * what a mind remembers.
 */

import "./panels.css";
import "./house.css";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { ButtonLink, Button, Card, Chip, Dot, EmptyNote, ErrorNote, Loading, Note, Table } from "../kit";
import { ago, shortDate } from "../lib/format";
import { hueVars } from "../lib/hues";
import { mindPath } from "../lib/routes";
import { getAudit, getHealth, getHouseMinds } from "../lib/views/calls";
import { AUDIT_LIMIT, auditCapNote, auditSlice, auditWords, connectorsWords, mindTitle, outcomeTone, reasonWords, registryNote, sourceWords, statusChip, whoWords, type AuditRow, type HouseMinds } from "../lib/views/system";
import { whenLabel } from "../lib/views/units";
import { usePageTitle } from "../shell/usePageTitle";
import { useResource, type Resource } from "../state/useResource";
import { useSession } from "../state/Session";
import { Leftovers } from "./system/Leftovers";
import { UpdatesCard, VersionCard } from "./system/Updates";
import { SigningIn } from "./system/SigningIn";

/** A section of the house: its name and what it is for in the margin, its rows beside them. */
function Room({ id, name, note, children }: { id: string; name: string; note: string; children: ReactNode }) {
  return (
    <section className="ms" aria-labelledby={id}>
      <div className="lab"><h2 id={id}>{name}</h2><p>{note}</p></div>
      <div className="body">{children}</div>
    </section>
  );
}

export default function System() {
  usePageTitle("system");
  const { status } = useSession();
  const minds = useResource((signal) => getHouseMinds(signal), []);
  const health = useResource((signal) => getHealth(signal), []);
  const audit = useResource((signal) => getAudit(AUDIT_LIMIT, signal), []);
  const reloadAll = (): void => {
    minds.reload();
    audit.reload();
  };

  return (
    <div className="house-page">
      <Link className="house-up" to="/">↑ Back to the minds</Link>
      <h1 className="title" style={{ marginTop: -24 }}>The house</h1>

      <Room id="th" name="This house" note="the one running here">
        <VersionCard />
        <section className="house-block" aria-labelledby="he">
          <div className="between">
            <h3 className="label" id="he">Server</h3>
            {health.state === "ready" && health.data && <Chip tone={health.data.ok ? "blue" : "red"}>{health.data.ok ? "answers" : "not well"}</Chip>}
          </div>
          {health.state === "loading" && <Loading>Asking…</Loading>}
          {health.state === "error" && <ErrorNote error={health.error} title="The server did not answer well." onRetry={health.reload} />}
          {health.data && (
            <div className="row">
              <span className="small muted">{health.data.service ?? "the Teiresias server"} · {health.data.ok ? "ok" : "not ok"} · asked just now</span>
              <Button small onClick={health.reload} disabled={health.reloading}>Ask again</Button>
            </div>
          )}
        </section>
        <UpdatesCard />
      </Room>

      <Room id="si" name="Signing in" note="who can come in">
        <SigningIn />
      </Room>

      <Room id="mi" name="Minds" note="who lives here">
        <MindsTable minds={minds} />
      </Room>

      <Room id="lo" name="Leftovers" note="from an unfinished start">
        {minds.data && minds.data.leftovers.length > 0 ? (
          <Leftovers leftovers={minds.data.leftovers} onCleaned={reloadAll} />
        ) : (
          <p className="muted" style={{ margin: 0 }}>{minds.state === "loading" ? "Looking…" : "Nothing is left over."}</p>
        )}
      </Room>

      <Room id="au" name="What changed" note="every change the house has made">
        <AuditLog audit={audit} />
      </Room>

      <footer className="between small faint" style={{ borderTop: "1px solid var(--line)", paddingTop: 20 }}>
        <span>Data stays on this computer unless a mind&rsquo;s consent says otherwise</span>
        <span>Teiresias {status?.version ?? ""} · Apache-2.0 · a Nekyia Labs project</span>
      </footer>
    </div>
  );
}

function MindsTable({ minds }: { minds: Resource<HouseMinds> }) {
  const data = minds.data;
  const note = data ? registryNote(data.registry) : null;
  return (
    <>
      {minds.state === "loading" && <Loading>Listing the minds…</Loading>}
      {minds.state === "error" && <ErrorNote error={minds.error} title="The minds could not be listed." onRetry={minds.reload} />}
      {note && <Note tone="amber" role="status">{note}</Note>}
      {data && data.minds.length === 0 && <EmptyNote title="No mind is listed.">Prepare a place to begin.</EmptyNote>}
      {data && data.minds.length > 0 && (
        <Card flush aria-label="The minds in this house">
          <Table caption="The minds in this house">
            <thead><tr><th>Mind</th><th>State</th><th>Connectors</th><th>Kept</th><th>Added</th><th>Doorways</th></tr></thead>
            <tbody>
              {data.minds.map((m) => {
                const chip = statusChip(m.status);
                return (
                  <tr key={m.slug}>
                    <td>
                      <span className="mind-name" style={hueVars(m.hue, m.slug)}>
                        <Dot />
                        {mindTitle(m)}
                      </span>
                    </td>
                    <td><Chip tone={chip.tone}>{chip.text}</Chip></td>
                    <td className="m">{connectorsWords(m)}{m.connectors.lastUsedAt ? ` · used ${ago(m.connectors.lastUsedAt, Date.now())}` : ""}</td>
                    <td className="muted small">{sourceWords(m)}</td>
                    <td className="m">{m.created ? shortDate(m.created) : "—"}</td>
                    <td>
                      <span className="doorways">
                        <Link to={mindPath(m.slug)}>self</Link>
                        <Link to={mindPath(m.slug, "now")}>now</Link>
                        <Link to={mindPath(m.slug, "rising")}>rising</Link>
                        <Link to={mindPath(m.slug, "deep")}>deep</Link>
                        <Link to={mindPath(m.slug, "floor")}>floor</Link>
                        <Link to={mindPath(m.slug, "settings")}>settings</Link>
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </Card>
      )}
      <div><ButtonLink small to="/minds/new">Prepare a place for another</ButtonLink></div>
    </>
  );
}

function AuditLog({ audit }: { audit: Resource<AuditRow[]> }) {
  const [shown, setShown] = useState(25);
  const rows = audit.data ? auditSlice(audit.data, shown) : null;
  return (
    <>
      <div className="between">
        <span className="small muted">Newest first. No secret, password or hash is ever written here.</span>
        <Button small onClick={audit.reload} disabled={audit.reloading}>Read again</Button>
      </div>
      {audit.state === "loading" && <Loading>Reading the log…</Loading>}
      {audit.state === "error" && <ErrorNote error={audit.error} title="The log could not be read." onRetry={audit.reload} />}
      {rows && rows.rows.length === 0 && <span className="muted">Nothing has been changed yet.</span>}
      {rows && rows.rows.length > 0 && (
        <Card flush aria-label="The audit log">
          <Table caption="The audit log">
            <thead><tr><th>When</th><th>What</th><th>Mind</th><th>By</th><th>Outcome</th></tr></thead>
            <tbody>
              {rows.rows.map((a, i) => (
                <tr key={`${a.time}-${i}`}>
                  <td className="m">{whenLabel(a.time, Date.now())}</td>
                  <td>{auditWords(a)}</td>
                  <td className="mono">{a.slug ?? "—"}</td>
                  <td className="muted small">{whoWords(a.who)}</td>
                  <td>
                    <Chip tone={outcomeTone(a.outcome)}>{a.outcome}</Chip>
                    {reasonWords(a.reason) && <span className="small faint"> · {reasonWords(a.reason)}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      )}
      {audit.data && auditCapNote(audit.data.length) && <span className="small faint">{auditCapNote(audit.data.length)}</span>}
      {rows && rows.more > 0 && <div><Button small onClick={() => setShown((n) => n + 25)}>Show 25 more ({rows.more} older)</Button></div>}
    </>
  );
}
