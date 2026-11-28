/**
 * Which answer may still be used. A read that was asked for one mind must never land on another's page, and a
 * read that has been overtaken (the person asked again, or went elsewhere) must not overwrite a newer one.
 * `begin` says what is being read and gives a token; `accepts` says whether an answer carrying that token,
 * for that thing, is still wanted; `cancel` makes every token so far worthless (the page is going away).
 * Pure (tests/dashboard-sky.test.ts); the page pairs it with an AbortController.
 */

export interface ReadGuard {
  begin: (key: string) => number;
  accepts: (token: number, key: string) => boolean;
  cancel: () => void;
}

export function readGuard(): ReadGuard {
  let latest = 0;
  let current = "";
  return {
    begin(key) {
      latest += 1;
      current = key;
      return latest;
    },
    accepts(token, key) {
      return token === latest && key === current;
    },
    cancel() {
      latest += 1;
    },
  };
}
