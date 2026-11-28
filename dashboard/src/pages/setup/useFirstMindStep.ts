/**
 * Step 5's data and logic: the first mind is the one `teiresias init` made, so this fills in who it is rather than
 * making a second. The server allows it only before the mind has ever landed (PUT /api/admin/minds/<slug>/details);
 * once it has, its identity is its own and the page says so.
 */

import { useEffect, useRef } from "react";
import { getSetupState, setFirstMindDetails } from "../../lib/setup/calls";
import { detailsBody, firstMindForm, landedWords } from "../../lib/setup/mind";
import type { SetupState } from "../../lib/setup/state";
import type { GuideHandle } from "./guideHandle";
import { useDoing } from "../settings/useDoing";
import { useMindForm } from "./useMindForm";

export function useFirstMindStep(state: SetupState | null, onDone: () => void, guide: GuideHandle) {
  const doing = useDoing();
  const mind = state?.mind;
  const landed = mind?.landed === true;
  const facts = mind ?? { name: null, pronouns: null, timezone: null, hue: null, with: null, detailed: false };
  const mindForm = useMindForm(() => firstMindForm(facts));

  // The page can open before the server has said who the mind is (the guide's state is being read again after a step):
  // until the person has typed or chosen something, what arrives is the starting point.
  const touched = useRef(false);
  const { reset } = mindForm;
  useEffect(() => {
    if (!touched.current) reset(firstMindForm({ name: facts.name, pronouns: facts.pronouns, timezone: facts.timezone, hue: facts.hue, with: facts.with, detailed: facts.detailed }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the facts are listed field by field
  }, [reset, facts.name, facts.pronouns, facts.timezone, facts.hue, facts.with, facts.detailed]);

  async function submit(): Promise<void> {
    if (!mind || landed || !mindForm.check.ready) return;
    // Saved, then the guide is read again, so the next page already knows who this mind is.
    const answer = await doing.run("details", async () => {
      await setFirstMindDetails(mind.slug, detailsBody(mindForm.form));
      return getSetupState();
    });
    if (!answer.ok) return;
    guide.apply(answer.value);
    onDone();
  }

  return {
    ...mindForm,
    set: (patch: Parameters<typeof mindForm.set>[0]) => {
      touched.current = true;
      mindForm.set(patch);
    },
    landed,
    landedWords: landed ? landedWords(mind?.name?.trim() || "The first mind") : null,
    busy: doing.busy !== null,
    error: doing.error,
    submit,
  };
}
