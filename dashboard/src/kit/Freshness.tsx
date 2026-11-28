/**
 * When what the page shows was read, and that it reads again on its own: "read 18:06 · again each minute". While a
 * quiet reload runs it says so, without moving anything.
 */
import { clockTime } from "../lib/format";

export function Freshness({ readAt, reloading, every = "each minute" }: { readAt: number | null; reloading?: boolean; every?: string }) {
  if (readAt === null) return null;
  return (
    <p className="freshness" aria-live="off">
      <span className="dot-still" aria-hidden="true" />
      {reloading ? "reading…" : `read ${clockTime(new Date(readAt).toISOString())}`}
      <span className="faint"> · again {every}</span>
    </p>
  );
}
