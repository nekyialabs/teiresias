/**
 * Where the first-run guide has got to, as the server says it (GET /api/admin/setup), and the seven steps by name.
 *
 * The step is worked out by the server from the house's own state (src/http/handlers/setup.ts `resumeStep`), never from
 * anything kept in the browser: a reload, a closed tab or another browser lands on the same step. This file only reads
 * the answer and knows the order of the steps.
 *
 * Pure (tests/dashboard-setup.test.ts): no DOM, no React, no fetch.
 */

import { flag, record, text, textOrNull } from "../normalize";

/** The seven pages of the guide, in order. */
export const STEPS = ["welcome", "password", "database", "cloudflare", "mind", "consent", "connect"] as const;
export type StepId = (typeof STEPS)[number];

/** What the server resumes at (the guide is over at "done"). */
export type ResumeStep = "database" | "cloudflare" | "mind" | "consent" | "connect" | "done";

export const STEP_TITLES: Record<StepId, string> = {
  welcome: "welcome",
  password: "password",
  database: "database",
  cloudflare: "Cloudflare (optional)",
  mind: "your first mind",
  consent: "what it may send",
  connect: "connect your AI",
};

/** "Step 3 of 7 · database". */
export const stepLine = (step: StepId, mindName?: string | null): string => {
  const title = step === "consent" && mindName ? `what ${mindName} may send` : STEP_TITLES[step];
  return `Step ${STEPS.indexOf(step) + 1} of ${STEPS.length} · ${title}`;
};

/** The bars at the top: done before, now, and still to come. */
export const barsFor = (step: StepId): Array<"done" | "now" | "later"> =>
  STEPS.map((_, index) => (index < STEPS.indexOf(step) ? "done" : index === STEPS.indexOf(step) ? "now" : "later"));

export const nextStep = (step: StepId): StepId | null => STEPS[STEPS.indexOf(step) + 1] ?? null;
export const previousStep = (step: StepId): StepId | null => STEPS[STEPS.indexOf(step) - 1] ?? null;

/**
 * Where the page opens. Before the password there is only the welcome. After it, the server's resume step; a guide that
 * is over but not finished (an app is connected, the person has not said they are done) opens on the last page.
 */
export function openingStep(passwordSet: boolean, resume: ResumeStep | null): StepId {
  if (!passwordSet) return "welcome";
  switch (resume) {
    case "cloudflare": return "cloudflare";
    case "mind": return "mind";
    case "consent": return "consent";
    case "connect":
    case "done": return "connect";
    default: return "database";
  }
}

/** Whether the person may go back from this step. The password cannot be chosen twice, so nothing goes back to it. */
export const canGoBack = (step: StepId, passwordSet: boolean): boolean => {
  const before = previousStep(step);
  if (!before) return false;
  return !(passwordSet && STEPS.indexOf(before) <= STEPS.indexOf("password"));
};

export interface SetupState {
  version: string;
  /** This house has a guide at all (a house set up before there was one does not). */
  guide: boolean;
  /** There is a guide and the person has not finished it: /setup is open to them. */
  open: boolean;
  step: ResumeStep;
  cloudflare: { configured: boolean; skipped: boolean; canSave: boolean };
  mind: {
    slug: string;
    name: string | null;
    pronouns: string | null;
    timezone: string | null;
    hue: string | null;
    with: string | null;
    detailed: boolean;
    /** null: the server could not say. */
    landed: boolean | null;
  };
  consentReviewed: boolean;
  connector: { count: number; lastUsedAt: string | null };
  finished: boolean;
}

const RESUME: readonly ResumeStep[] = ["database", "cloudflare", "mind", "consent", "connect", "done"];

/** The answer of GET /api/admin/setup, tolerant of a field that is not there. */
export function normalizeSetupState(v: unknown): SetupState {
  const r = record(v);
  const cf = record(r.cloudflare);
  const m = record(r.mind);
  const c = record(r.connector);
  return {
    version: text(r.version),
    guide: flag(r.guide),
    open: flag(r.open),
    step: (RESUME as readonly string[]).includes(r.step as string) ? (r.step as ResumeStep) : "database",
    cloudflare: { configured: flag(cf.configured), skipped: flag(cf.skipped), canSave: flag(cf.canSave) },
    mind: {
      // The first mind's short name is the house's, whatever it is (WREN, ORRIN, BRAM); the server says it. Empty: not told yet.
      slug: text(m.slug, ""),
      name: textOrNull(m.name),
      pronouns: textOrNull(m.pronouns),
      timezone: textOrNull(m.timezone),
      hue: textOrNull(m.hue),
      with: textOrNull(m.with),
      detailed: flag(m.detailed),
      landed: typeof m.landed === "boolean" ? m.landed : null,
    },
    consentReviewed: flag(r.consentReviewed),
    connector: { count: typeof c.count === "number" ? c.count : 0, lastUsedAt: textOrNull(c.lastUsedAt) },
    finished: flag(r.finished),
  };
}

/** What the page believes the instant the password is set, before the server has been asked again. */
export const JUST_STARTED: SetupState = {
  version: "",
  guide: true,
  open: true,
  step: "database",
  cloudflare: { configured: false, skipped: false, canSave: true },
  // The slug is the server's to say: the guide is read again at once, and no page acts on the mind before it is here.
  mind: { slug: "", name: null, pronouns: null, timezone: null, hue: null, with: null, detailed: false, landed: false },
  consentReviewed: false,
  connector: { count: 0, lastUsedAt: null },
  finished: false,
};

/** The first mind in a sentence: its name once it has been given its details, else "your first mind". */
export function firstMindName(state: Pick<SetupState, "mind"> | null): string {
  const name = state?.mind.name?.trim();
  return state?.mind.detailed && name ? name : "your first mind";
}
