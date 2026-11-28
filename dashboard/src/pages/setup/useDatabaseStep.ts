/**
 * Step 3's data and logic: ask the server to run the database checks (read-only), and say whether the person may go
 * on. The server answers all of them at once with how long each took; nothing is written.
 */

import { getDatabaseChecks } from "../../lib/setup/calls";
import { logRows, mayContinue } from "../../lib/setup/database";
import { useResource } from "../../state/useResource";

export function useDatabaseStep() {
  const checks = useResource((signal) => getDatabaseChecks(signal), []);
  return {
    state: checks.state,
    error: checks.error,
    data: checks.data,
    rows: checks.data ? logRows(checks.data.checks) : [],
    mayContinue: mayContinue(checks.data),
    /** Run the checks again. */
    again: checks.reload,
    running: checks.state === "loading" || checks.reloading,
  };
}
