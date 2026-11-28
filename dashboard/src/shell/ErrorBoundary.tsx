/**
 * The last line of defence: if a page throws while it draws, show one plain sentence and a way to start again,
 * in the kit's look, instead of a blank screen. It starts afresh when `resetKey` changes (the address).
 * A page's code that cannot be fetched (after an update replaced the server's files) gets its own sentence and a Reload.
 */

import { Component, type ErrorInfo, type ReactNode } from "react";
import { Button, Note } from "../kit";
import { isChunkLoadFailure } from "../lib/chunk";

interface Props {
  children: ReactNode;
  resetKey?: string;
}

interface State {
  failed: boolean;
  chunk: boolean;
  key: string | undefined;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { failed: false, chunk: false, key: this.props.resetKey };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { failed: true, chunk: isChunkLoadFailure(error) };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.resetKey !== state.key ? { failed: false, chunk: false, key: props.resetKey } : null;
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    // The browser's console, for whoever is looking after this machine; nothing is sent anywhere.
    console.error("The dashboard hit an error while drawing a page:", error, info.componentStack);
  }

  render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="app" style={{ alignItems: "center", justifyContent: "center" }}>
        <div style={{ maxWidth: 520, padding: 16, display: "flex", flexDirection: "column", gap: 14 }}>
          {this.state.chunk ? (
            // worded: DRAFT (Fable), awaiting Simon
            <Note tone="amber" icon="!" role="alert">
              This page could not be loaded. The house may have been updated while this window was open; reloading fetches the new version.
            </Note>
          ) : (
            <Note tone="red" icon="!" role="alert">
              Something went wrong drawing this page. Nothing has been changed; reloading usually puts it right, and the browser's console has the detail.
            </Note>
          )}
          <div className="row">
            <Button variant="primary" onClick={() => window.location.reload()}>{this.state.chunk ? "Reload" : "Reload the page"}</Button>
            <a className="btn" href="/">Back to Home</a>
          </div>
        </div>
      </main>
    );
  }
}
