/**
 * A mind's own shell: a bar, and the descent in the first person (Self, Now, Rising, The deep, with the depth gauge on
 * the left; no floor and no settings drawer, which are the house's). Its bar has no other mind and nothing house-wide
 * to reach. The gate allows this shell only at /self and the levels under it.
 */

import { createContext, useContext, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { Chip, Gauge, Light, cx, type GaugeLevel } from "../kit";
import { getSelfMe } from "../lib/api";
import { nameFromSlug } from "../lib/format";
import { hueVars } from "../lib/hues";
import { OWN_WHISPERS } from "../lib/mindPage";
import { OWN_LEVELS, depthOf, levelOf, matchRoute, ownPath } from "../lib/routes";
import type { MeResponse } from "../lib/types";
import { useResource, type Resource } from "../state/useResource";
import { useSession } from "../state/Session";
import { widthClass, widthOf } from "../lib/width";
import { ArrivalMain } from "./ArrivalMain";
import { WidthProvider, WidthSwitch, useWidthChoice } from "./PageWidth";
import "./shell.css";

const SelfCtx = createContext<Resource<MeResponse> | null>(null);

/** The mind's own view of itself, loaded once by the shell. */
export function useSelf(): Resource<MeResponse> {
  const value = useContext(SelfCtx);
  if (!value) throw new Error("useSelf is used inside MindShell");
  return value;
}

export function MindShell({ mind, children }: { mind: string; children: ReactNode }) {
  return (
    <WidthProvider>
      <OwnFrame mind={mind}>{children}</OwnFrame>
    </WidthProvider>
  );
}

function OwnFrame({ mind, children }: { mind: string; children: ReactNode }) {
  const choice = useWidthChoice();
  const { signOut } = useSession();
  const me = useResource((signal) => getSelfMe(signal), []);
  const { pathname } = useLocation();
  const name = me.data?.mind.name ?? nameFromSlug(mind);
  const hue = me.data?.mind.hue ?? null;
  const view = matchRoute(pathname).route.view;
  const here = levelOf(view);
  const levels: GaugeLevel[] = OWN_LEVELS.map((level) => ({
    id: level.id,
    label: level.label,
    whisper: OWN_WHISPERS[level.id] ?? "",
    to: ownPath(level.id),
    current: level.id === here,
  }));

  return (
    <SelfCtx.Provider value={me}>
      <div className={cx("app", `d${depthOf(view)}`)} style={hueVars(hue, mind)}>
        <a className="skip" href="#main">Skip to the page</a>
        <header className="bar">
          <span className="brand">Teiresias</span>
          <Chip tone="amber">
            <Light breathing />
            {/* worded: DRAFT (Fable), awaiting Simon */}
            signed in as {name}
          </Chip>
          <span className="grow" />
          <WidthSwitch />
          <button type="button" className="linkbtn" onClick={() => void signOut()}>Leave</button>
        </header>
        <div className={cx("descent", widthClass(widthOf(choice, view)))}>
          <Gauge levels={levels} label="Depth" />
          <ArrivalMain className="page">{children}</ArrivalMain>
        </div>
      </div>
    </SelfCtx.Provider>
  );
}
