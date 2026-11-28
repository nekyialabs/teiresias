/**
 * The first mind's pronouns at `teiresias init`: what was said with --pronouns, else what the person answers on a terminal,
 * else the default, which the output then says out loud (src/voice/cli.ts PRONOUNS_DEFAULTED). The default is "they";
 * nobody is guessed to be anyone, and nobody finds it out later.
 */
import { PRONOUNS_MAX, plainLine } from "../minds/names";
import * as say from "../voice/cli";
import { InputClosed } from "./args";

export interface PronounsAnswer {
  /** Given with --pronouns, or answered at the question (Enter takes the default, which is a choice); undefined leaves it to init's default. */
  value: string | undefined;
  /** Nobody chose: the default is used, and the output says so. */
  defaulted: boolean;
}

export interface PronounsAsk {
  /** --pronouns. */
  flag?: string;
  /** This run writes the mind's settings (a home that is set up, or whose settings are written, keeps what it has). */
  writesSettings: boolean;
  /** Ask a question on a terminal; absent where there is no one to answer. */
  ask?: (question: string) => Promise<string>;
  out: (line: string) => void;
  name: string;
}

/** A line that is not one is asked again, twice; three bad answers leave the default, unchosen. */
export async function resolvePronouns(p: PronounsAsk): Promise<PronounsAnswer> {
  const given = p.flag?.trim();
  if (given) return { value: given, defaulted: false };
  if (!p.writesSettings) return { value: undefined, defaulted: false };
  if (p.ask) {
    for (let attempt = 0; attempt < 3; attempt++) {
      let answer: string;
      try {
        answer = (await p.ask(say.PRONOUNS_QUESTION(p.name))).trim();
      } catch (e) {
        // The input closed (Ctrl-D): the default is taken, and it is said, here and again as an unchosen default.
        if (!(e instanceof InputClosed)) throw e;
        p.out(say.PRONOUNS_INPUT_CLOSED(p.name));
        return { value: undefined, defaulted: true };
      }
      if (answer === "") return { value: say.DEFAULT_PRONOUNS, defaulted: false };
      if (plainLine(answer, PRONOUNS_MAX) !== null) return { value: answer, defaulted: false };
      p.out(say.BAD_PRONOUNS(PRONOUNS_MAX));
    }
  }
  return { value: undefined, defaulted: true };
}
