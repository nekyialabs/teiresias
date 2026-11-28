/**
 * useSectionParams: the floor's address is one query shared by its sections (the Landing's tool, the Database's table, the
 * Logs' filter), so a section reads all of it and writes only its own keys (lib/views/floor.ts `mergeParams`). The
 * fragment stays too, as it did in shell/useFloorParams.ts.
 */

import { useCallback } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { mergeParams } from "../../lib/views/floor";

type Next = Record<string, string> | URLSearchParams;

/** A link that changes only a section's own keys and stays on the page where it is (a table in the tree, a landing in the list). */
export function useSectionLink(owned: readonly string[], toHash?: string): (next: Next) => { pathname: string; search: string; hash: string } {
  const [params] = useSearchParams();
  const { pathname, hash } = useLocation();
  return useCallback(
    (next) => {
      const search = mergeParams(params, owned, next).toString();
      return { pathname, search: search ? `?${search}` : "", hash: toHash ?? hash };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [params, pathname, hash, toHash],
  );
}

export function useSectionParams(owned: readonly string[]): [URLSearchParams, (next: Next, options?: { replace?: boolean }) => void] {
  const [params] = useSearchParams();
  const { pathname, hash } = useLocation();
  const navigate = useNavigate();
  const set = useCallback(
    (next: Next, options?: { replace?: boolean }): void => {
      const search = mergeParams(params, owned, next).toString();
      navigate({ pathname, search: search ? `?${search}` : "", hash }, { replace: options?.replace });
    },
    // `owned` is a constant list of the section's keys.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [navigate, pathname, hash, params],
  );
  return [params, set];
}
