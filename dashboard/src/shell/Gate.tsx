/**
 * The gate, as a layout route: every page is inside it. It waits for the server to say who is looking, asks
 * lib/gate.ts what to do with the address, and then either sends you on or puts the right shell round the page.
 */

import { Navigate, Outlet, useLocation } from "react-router-dom";
import { ErrorNote, Loading } from "../kit";
import { decideGate } from "../lib/gate";
import { RosterProvider } from "../state/Roster";
import { UpdatesProvider } from "../state/Updates";
import { useSession } from "../state/Session";
import { HouseShell } from "./HouseShell";
import { MindShell } from "./MindShell";

export function Gate() {
  const { phase, status, session, error, reload, guide } = useSession();
  const location = useLocation();

  if (phase === "loading") {
    return (
      <main className="app" style={{ alignItems: "center", justifyContent: "center" }}>
        <Loading>Opening Teiresias…</Loading>
      </main>
    );
  }
  if (phase === "error" || !status) {
    return (
      <main className="app" style={{ alignItems: "center", justifyContent: "center" }}>
        <div style={{ maxWidth: 520, padding: 16 }}>
          <ErrorNote error={error} title="Teiresias did not answer." onRetry={reload} />
        </div>
      </main>
    );
  }

  // A signed-in house waits for the server to say where the first-run guide is before it is sent anywhere.
  if (session?.kind === "house" && status.passwordSet && (guide.phase === "idle" || guide.phase === "loading")) {
    return (
      <main className="app" style={{ alignItems: "center", justifyContent: "center" }}>
        <Loading>Opening Teiresias…</Loading>
      </main>
    );
  }
  const guideOpen = guide.phase === "ready" && guide.state ? guide.state.open : undefined;
  const decision = decideGate({ status, session, pathname: location.pathname + location.search, guideOpen });
  if (decision.action === "redirect") return <Navigate to={decision.to} replace />;

  if (decision.shell === "house") {
    return (
      <RosterProvider>
        <UpdatesProvider>
          <HouseShell>
            <Outlet />
          </HouseShell>
        </UpdatesProvider>
      </RosterProvider>
    );
  }
  if (decision.shell === "mind" && session?.kind === "mind") {
    return (
      <MindShell mind={session.mind}>
        <Outlet />
      </MindShell>
    );
  }
  return <Outlet />;
}
