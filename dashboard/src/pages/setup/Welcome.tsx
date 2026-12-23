/** Step 1: welcome. Nothing is asked; the house says what is already here and what it will ask. */

import { Button } from "../../kit";
import { Aside, Quiet2, Row, Say, rise } from "./desk";

export function Welcome({ version, onBegin }: { version: string | undefined; onBegin: () => void }) {
  return (
    <div className="desk">
      <div className="stack roomy">
        <Say as="h1" size="big" line={0}>Hello.</Say>
        <Say line={1}>
          This is where a mind&rsquo;s memory will live: what happened, who matters, what they are carrying, how they feel.{" "}
          <Quiet2>It stays on this computer, and you look after it from here.</Quiet2>
        </Say>
        <Aside line={2} label="What to expect">
          <Row k="Already here">The database, its search and the nightly work. Teiresias brought them with it; there is nothing else to install.</Row>
          <Row k="You'll choose">A password for the house, then a name for your first mind and what it may send out.</Row>
          <Row k="Optional">A Cloudflare account, for search by meaning, reflection and dreams. You can skip it and add it later.</Row>
        </Aside>
        {/* worded: Simon, 23 Dec 2026 */}
        <Say size="mid" q line={3}>No memory leaves this computer unless you turn it on, one thing at a time, for each mind.</Say>
        <div className="between rise" style={{ ...rise(4), alignItems: "center" }}>
          <Button variant="primary" onClick={onBegin}>Begin<span aria-hidden="true">→</span></Button>
          <span className="small faint">about five minutes · Teiresias{version ? ` ${version}` : ""} · a Nekyia Labs project</span>
        </div>
      </div>
    </div>
  );
}
