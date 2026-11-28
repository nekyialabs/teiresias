/** usePageTitle: puts the page's name in the browser tab ("Home · Teiresias"). */
import { useEffect } from "react";
import { documentTitle, type ViewId } from "../lib/routes";


export function usePageTitle(view: ViewId, mindName?: string | null): void {
  useEffect(() => {
    document.title = documentTitle(view, mindName);
  }, [view, mindName]);
}
