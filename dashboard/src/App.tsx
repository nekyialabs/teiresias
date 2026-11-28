/**
 * The route map, built from lib/routes.ts so the address, the view and who may see it are written once.
 * Every route is inside the Gate, which decides (lib/gate.ts) whether you are let through, sent to sign in,
 * sent to set up, or shown only a mind's own view.
 */

import { lazy, Suspense, type ReactElement } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { Loading } from "./kit";
import { redirectOf, ROUTES, type ViewId } from "./lib/routes";
import Home from "./pages/Home";
import MindDeep from "./pages/MindDeep";
import MindNow from "./pages/MindNow";
import MindSelf from "./pages/MindSelf";
import NotFound from "./pages/NotFound";
import Self from "./pages/Self";
import SelfDeep from "./pages/SelfDeep";
import SelfNow from "./pages/SelfNow";
import SignIn from "./pages/SignIn";
import System from "./pages/System";
import { ErrorBoundary } from "./shell/ErrorBoundary";
import { Gate } from "./shell/Gate";
import { SessionProvider } from "./state/Session";

// The heavy pages load when they are first opened. Sign-in, Home and a mind's Self and Now stay in the first load.
const MindFloor = lazy(() => import("./pages/MindFloor"));
const MindRising = lazy(() => import("./pages/MindRising"));
const SelfRising = lazy(() => import("./pages/SelfRising"));
const AddMind = lazy(() => import("./pages/AddMind"));
const Setup = lazy(() => import("./pages/Setup"));
const Update = lazy(() => import("./pages/Update"));

/** A page that loads on demand: the kit's Loading shows in its place (inside the Gate's shell) until its code arrives. */
// worded: DRAFT (Fable), awaiting Simon
const later = (page: ReactElement): ReactElement => <Suspense fallback={<Loading>Opening the page…</Loading>}>{page}</Suspense>;
/** The same for a page about one mind in the house: its frame has not arrived, so the line sits in a plain page of its own. */
const laterInMind = (page: ReactElement): ReactElement => (
  <Suspense fallback={<div className="main"><Loading>Opening the page…</Loading></div>}>{page}</Suspense>
);

/** An old address (a mind's room, sky or lab) goes to where it went; the query stays and a lab tab becomes a fragment of the floor. */
function OldAddress() {
  const { pathname, search, hash } = useLocation();
  return <Navigate to={redirectOf(pathname, search, hash) ?? "/"} replace />;
}

/** The page for each view. A mind's settings are a drawer over its Self, so both are the one page. */
const PAGES: Record<ViewId, ReactElement> = {
  home: <Home />,
  signin: <SignIn />,
  setup: later(<Setup />),
  system: <System />,
  update: later(<Update />),
  addMind: later(<AddMind />),
  mindSelf: <MindSelf />,
  mindNow: <MindNow />,
  mindRising: laterInMind(<MindRising />),
  mindDeep: <MindDeep />,
  mindFloor: laterInMind(<MindFloor />),
  mindSettings: <MindSelf />,
  ownSelf: <Self />,
  ownNow: <SelfNow />,
  ownRising: later(<SelfRising />),
  ownDeep: <SelfDeep />,
  redirect: <OldAddress />,
  notFound: <NotFound />,
};

/** The boundary starts afresh when the address changes, so one page failing does not fail the next. */
function Guarded({ children }: { children: ReactElement }) {
  const { pathname } = useLocation();
  return <ErrorBoundary resetKey={pathname}>{children}</ErrorBoundary>;
}

export default function App() {
  return (
    <BrowserRouter>
      <SessionProvider>
        <Guarded>
          <Routes>
            <Route element={<Gate />}>
              {ROUTES.map((route) => (
                <Route key={route.path} path={route.path} element={PAGES[route.view]} />
              ))}
              <Route path="*" element={PAGES.notFound} />
            </Route>
          </Routes>
        </Guarded>
      </SessionProvider>
    </BrowserRouter>
  );
}
