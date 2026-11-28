/**
 * The house's shell: a slim bar (TEIRESIAS, the minds as lights, a door to the house's own rooms, and sign out), and the
 * page under it. There is no rail. A page about one mind (depth 1 to 5) brings its own frame, the descent
 * (shell/MindPage.tsx); every other page sits in a <main> here. Either way the page arrives out of the mist
 * in the direction it came (shell/ArrivalMain.tsx).
 */

import type { ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { JumpButton } from "./JumpBox";
import { Button, Chip, Light, Note, cx } from "../kit";
import { hueVars } from "../lib/hues";
import { depthOf, matchRoute, mindPath } from "../lib/routes";
import { railChipVersion } from "../lib/views/updates";
import { useRoster } from "../state/Roster";
import { useSession } from "../state/Session";
import { useUpdates } from "../state/Updates";
import { ArrivalMain } from "./ArrivalMain";
import { WidthProvider, WidthSwitch } from "./PageWidth";
import "./shell.css";

export function HouseShell({ children }: { children: ReactNode }) {
  return (
    <WidthProvider>
      <HouseFrame>{children}</HouseFrame>
    </WidthProvider>
  );
}

function HouseFrame({ children }: { children: ReactNode }) {
  const { signOut } = useSession();
  const { home, mindsForRail, stale } = useRoster();
  // The straw chip on the door to the house's rooms, while a newer version waits and the person has not skipped it. It says so in words for a screen reader.
  const waiting = railChipVersion(useUpdates().view);
  const location = useLocation();
  const depth = depthOf(matchRoute(location.pathname).route.view);
  const roster = home.state === "error" ? "error" : home.state === "loading" ? "loading" : "ready";
  // Home says it in its own place, with a retry; the update page has its own message about the house being away.
  const staleNote = stale && location.pathname !== "/" && !location.pathname.startsWith("/system/update");

  return (
    <div className={cx("app", `d${depth}`)}>
      <a className="skip" href="#main">Skip to the page</a>
      <header className="bar">
        <Link className="brand" to="/">Teiresias</Link>
        <nav className="minds" aria-label="Minds">
          {roster === "loading" && mindsForRail.length === 0 && <span className="quiet" role="status">Loading minds…</span>}
          {roster === "error" && (
            <span className="quiet" role="alert">
              Could not load the minds. <button type="button" className="linkbtn" onClick={home.reload}>Try again</button>
            </span>
          )}
          {mindsForRail.map((mind) => (
            <NavLink key={mind.slug} to={mindPath(mind.slug)} style={hueVars(mind.hue, mind.slug)}>
              <Light breathing={mind.connected} trouble={mind.attention > 0} state={mind.readable ? undefined : "out"} />
              {mind.name}
              {mind.attention > 0 && (
                <span className="sr-only">{mind.attention === 1 ? ": 1 thing wants a look" : `: ${mind.attention} things want a look`}</span>
              )}
              {!mind.readable && <span className="sr-only">: could not be read just now</span>}
            </NavLink>
          ))}
        </nav>
        <span className="grow" />
        <JumpButton />
        {depth > 0 && <WidthSwitch />}
        <NavLink className="door" to="/system">
          The house
          {waiting && <Chip tone="amber"><span className="sr-only">update waiting: </span>{waiting}</Chip>}
        </NavLink>
        <button type="button" className="linkbtn" onClick={() => void signOut()}>Sign out</button>
      </header>
      {staleNote && (
        <div className="stale">
          {/* worded: DRAFT (Fable), awaiting Simon */}
          <Note tone="amber" icon="!" role="status" action={<Button small onClick={home.reload}>Try again</Button>}>
            The house is not answering. What is shown is from the last time it did.
          </Note>
        </div>
      )}
      {depth > 0 ? (
        children
      ) : (
        <ArrivalMain className="main">
          <div className="wrap">{children}</div>
        </ArrivalMain>
      )}
    </div>
  );
}
