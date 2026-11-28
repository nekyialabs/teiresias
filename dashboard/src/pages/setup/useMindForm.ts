/** The state of a mind's details form (name, who they are with, pronouns, zone, colour), shared by the first-run guide and Add a mind. */

import { useCallback, useMemo, useState } from "react";
import { checkMindForm, type MindForm } from "../../lib/setup/mind";

export function useMindForm(initial: () => MindForm) {
  const [form, setForm] = useState<MindForm>(initial);
  const check = useMemo(() => checkMindForm(form), [form]);
  const set = useCallback((patch: Partial<MindForm>) => setForm((f) => ({ ...f, ...patch })), []);
  const reset = useCallback((next: MindForm) => setForm(next), []);
  return {
    form,
    check,
    // Stable, so an effect may depend on it.
    set,
    /** Start again from different values (when what the server says arrives after the form was made). */
    reset,
  };
}

export type MindFormState = ReturnType<typeof useMindForm>;
