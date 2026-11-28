/** What a step is given to tell the page that the guide moved on: ask the server again, or take the state an answer already carries. */

import type { SetupState } from "../../lib/setup/state";

export interface GuideHandle {
  reload: () => void;
  apply: (state: SetupState) => void;
}
