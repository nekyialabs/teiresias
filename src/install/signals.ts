/**
 * The signals that mean "stop": Ctrl-C, the terminal or console window closing, and a polite kill. Every command
 * that has started a Postgres listens for them, so that none is left running when a person gives up on a command.
 * Windows names its own: Ctrl-Break is SIGBREAK, and closing the console window is SIGHUP.
 */
export function defaultSignals(platform: NodeJS.Platform = process.platform): NodeJS.Signals[] {
  return platform === "win32" ? ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"] : ["SIGINT", "SIGTERM", "SIGHUP"];
}

/** Call `handler` on any of the signals; returns the function that takes the listeners off. */
export function onStopSignals(signals: readonly NodeJS.Signals[], handler: (signal: NodeJS.Signals) => void): () => void {
  const listeners = signals.map((signal) => {
    const listener = (): void => handler(signal);
    process.on(signal, listener);
    return [signal, listener] as const;
  });
  return () => {
    for (const [signal, listener] of listeners) process.off(signal, listener);
  };
}
