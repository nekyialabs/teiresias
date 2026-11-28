/**
 * useFloorParams: `useSearchParams`, but the fragment stays. The floor keeps its place in the address
 * (`/minds/WREN/floor#records`), and react-router's own setter would drop it, so the floor would go back to its first place
 * every time a table is sorted or a landing is chosen. The Database, the Landing and the Logs read and write their query
 * through this.
 */

import { useCallback } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";

type Next = Record<string, string> | URLSearchParams;

export function useFloorParams(): [URLSearchParams, (next: Next, options?: { replace?: boolean }) => void] {
  const [params] = useSearchParams();
  const { pathname, hash } = useLocation();
  const navigate = useNavigate();
  const set = useCallback(
    (next: Next, options?: { replace?: boolean }): void => {
      const search = new URLSearchParams(next).toString();
      navigate({ pathname, search: search ? `?${search}` : "", hash }, { replace: options?.replace });
    },
    [navigate, pathname, hash],
  );
  return [params, set];
}
