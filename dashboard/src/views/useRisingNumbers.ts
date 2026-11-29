/**
 * The numbers the Rising page takes from the room view (offers waiting, and by kind; memories risen from the deep), read once for a
 * mind (the house looking at it, or the mind itself). Null while it loads, when there is no mind to read yet (null source),
 * and when the room could not be read: the page then says nothing of them rather than guess.
 */

import { useMemo } from "react";
import { sourceKey, type MindSource } from "../lib/views/mindSource";
import type { RisingNumbers } from "../lib/views/rising";
import { loadRoom } from "../lib/views/source";
import { useResource } from "../state/useResource";

export function useRisingNumbers(source: MindSource | null): RisingNumbers | null {
  const key = source ? sourceKey(source) : "none";
  const room = useResource((signal) => (source ? loadRoom(source, signal) : Promise.resolve(null)), [key]);
  const data = room.data;
  return useMemo(() => (data
    ? { offers: data.beneath.offers_waiting, risen: data.beneath.risen_from_the_deep, byKind: data.beneath.offers_by_kind }
    : null), [data]);
}
