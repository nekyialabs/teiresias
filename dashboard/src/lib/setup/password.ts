/**
 * Step 2: the setup code and the house password. The rules are the server's own (src/house/house.ts: 12 to 512
 * characters; src/house/setup-code.ts: twelve characters, case, spaces and dashes not mattering); this only says so
 * before a call is wasted. The server has the last word, and its sentence is what is shown when it refuses.
 *
 * Pure (tests/dashboard-setup.test.ts). Nothing typed here is kept: the page clears the fields once the call is made.
 */

export const MIN_PASSWORD = 12;
export const MAX_PASSWORD = 512;
export const CODE_CHARS = 12;

/** What was typed as the code, made into the characters it is (the server does the same). */
export const cleanCode = (typed: string): string => typed.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** "k7qm2xva" as it is typed: groups of four with dashes, so the person can see they have it right. */
export function groupCode(typed: string): string {
  const clean = cleanCode(typed).slice(0, CODE_CHARS);
  return clean.match(/.{1,4}/g)?.join("-") ?? "";
}

export interface PasswordForm {
  code: string;
  password: string;
  again: string;
}

export interface PasswordCheck {
  /** Whether the call may be made. */
  ready: boolean;
  passwordProblem: string | null;
  againProblem: string | null;
  /** "They match, and it is long enough." once both are true. */
  good: boolean;
}

/** What is wrong with the form so far. A field the person has not got to yet is not a problem (`touched`). */
export function checkPasswordForm(form: PasswordForm, touched: { password: boolean; again: boolean } = { password: true, again: true }): PasswordCheck {
  const length = [...form.password].length;
  const codeReady = cleanCode(form.code).length === CODE_CHARS;
  const longEnough = length >= MIN_PASSWORD && length <= MAX_PASSWORD;
  const passwordProblem =
    length === 0 || !touched.password ? null
    : length < MIN_PASSWORD ? `At least ${MIN_PASSWORD} characters. This is ${length}.`
    : length > MAX_PASSWORD ? `At most ${MAX_PASSWORD} characters.`
    : null;
  const matches = form.again === form.password;
  const againProblem = form.again.length === 0 || !touched.again || matches ? null : "The two do not match.";
  return {
    ready: codeReady && longEnough && matches && form.again.length > 0,
    passwordProblem,
    againProblem,
    good: longEnough && matches && form.again.length > 0,
  };
}

/** Said under the code field when the server has no code to type: a house made before the code existed. */
export const NO_CODE_WORDS =
  "This house has no setup code yet. In a terminal on the computer where Teiresias runs, type: teiresias setup-code --new. It prints a code to type here. (For a server started another way, run it with LOCAL_MIND_DATA_DIR set to the folder the server uses.)";

/** Said above the code field when there is one. */
export const WHERE_THE_CODE_IS =
  "Whoever is at the computer where Teiresias runs has it: it was printed when Teiresias was set up, and `teiresias status` shows it again. It works once.";
