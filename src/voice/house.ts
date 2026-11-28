/**
 * Voice: signing in. What the house door says to a person (and to a mind at the "I am a mind" door).
 *
 * Plain sentences, none of them naming a secret or saying which half of a pair was wrong.
 */

// worded: DRAFT (Fable), awaiting Simon
export const SIGN_IN_NOT_ON_THIS_SERVER = "Signing in is not set up on this server.";

// worded: DRAFT (Fable), awaiting Simon
export const SIGN_IN_STORE_UNREADABLE =
  "The house's sign-in file could not be read, so nothing was changed. The cause is in the server log.";

// worded: DRAFT (Fable), awaiting Simon
export const SIGN_IN_BAD_REQUEST = "That request was not in the shape the door expects.";

// worded: DRAFT (Fable), awaiting Simon
export const SIGN_IN_WRONG_PASSWORD = "That is not the house password.";

// worded: DRAFT (Fable), awaiting Simon
export const SIGN_IN_WRONG_MIND_KEY = "That mind and key do not go together.";

// worded: DRAFT (Fable), awaiting Simon
export const SIGN_IN_TOO_MANY = (seconds: number): string =>
  `Too many tries. Wait ${seconds} second${seconds === 1 ? "" : "s"} and try again.`;

// worded: DRAFT (Fable), awaiting Simon
export const SIGN_IN_NO_PASSWORD_YET = "No house password has been set yet; set one first.";

// worded: DRAFT (Fable), awaiting Simon
export const SETUP_ALREADY_DONE = "The house password is already set. To change it, sign in and change it.";

// worded: DRAFT (Fable), awaiting Simon
export const PASSWORD_TOO_SHORT = (minimum: number): string =>
  `The house password needs at least ${minimum} characters.`;

// worded: DRAFT (Fable), awaiting Simon
export const PASSWORD_TOO_LONG = (maximum: number): string =>
  `The house password can be at most ${maximum} characters.`;

// worded: DRAFT (Fable), awaiting Simon
export const NOT_SIGNED_IN = "You are not signed in.";

// worded: DRAFT (Fable), awaiting Simon
export const HOUSE_ONLY = "Only someone signed in to the house can do that.";

// worded: DRAFT (Fable), awaiting Simon
export const MIND_SESSION_READ_ONLY =
  "A mind signed in at this door can read its own memory, and nothing else.";

// worded: DRAFT (Fable), awaiting Simon
export const NEEDS_CSRF_HEADER =
  "A request made from a signed-in browser that changes something must carry the header X-Teiresias: 1.";

// worded: DRAFT (Fable), awaiting Simon
export const SIGNED_OUT_EVERYWHERE = "Signed out everywhere. Every sign-in, on every device, has stopped working.";

// worded: DRAFT (Fable), awaiting Simon
export const PASSWORD_CHANGED =
  "The house password is changed. Every other sign-in has stopped working; this one is renewed.";

// worded: DRAFT (Fable), awaiting Simon
export const SIGNED_OUT = "Signed out.";

// worded: DRAFT (Fable), awaiting Simon
export const METHOD_NOT_ALLOWED = "That door does not take that kind of request.";

// worded: DRAFT (Fable), awaiting Simon
export const UNKNOWN_DOOR = "There is no such door.";

// worded: DRAFT (Fable), awaiting Simon
export const WRONG_HOST =
  "This server does not answer to that address for signing in. If it should, add the name to LOCAL_MIND_ALLOWED_HOSTS.";

// worded: DRAFT (Fable), awaiting Simon
export const NEEDS_CSRF_HEADER_AT_DOOR =
  "This door must be asked with the header X-Teiresias: 1, as the dashboard does.";

// worded: DRAFT (Fable), awaiting Simon
export const PASSWORD_UNCHANGED = "The new password is the same as the old one.";

// ─── The one-time setup code ────────────────────────────────────────────────

// worded: DRAFT, awaiting the house
export const SETUP_CODE_REQUIRED = "The setup code is needed to choose the house password. It was printed by `teiresias init`; `teiresias status` shows it again.";

// worded: DRAFT, awaiting the house
export const SETUP_CODE_WRONG = "That is not the setup code. Check it against the one at the terminal: `teiresias status` shows it.";

/** The house has no password and no code to type: a home made before the code existed, or a code that cannot be read. */
// worded: DRAFT, awaiting the house
export const SETUP_CODE_MISSING =
  "This house has no setup code yet. Whoever is at the computer where the server runs makes one with `teiresias setup-code --new`. For a server started another way (`npm run local:start`) run it with LOCAL_MIND_DATA_DIR set to the folder the server uses; for a home somewhere else, add `--home <folder>`.";
