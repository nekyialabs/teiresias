/**
 * The floor's instruments: the lines the house reads over a mind's substrate (Answering shows them under its facts), and
 * the Records table of what is kept, each row opening its table in the Database. Everything here is read. The weather,
 * the dreams and the drives, which this page used to count, are the pages above (Now and The deep); the night's passes are
 * in the Logs.
 */

import "../panels.css";
import { Link } from "react-router-dom";
import { Button, Chip, Dot, Table } from "../../kit";
import { ago } from "../../lib/format";
import type { HomeCardOk } from "../../lib/types";
import { RECORDS_KEYS, recordRows } from "../../lib/views/floor";
import { stateColour, stateWord, statusWords, type LabView } from "../../lib/views/lab";
import { useSectionLink } from "../floor/useSectionParams";

/** What the house reads, line by line, with the dot that says whether it wants a look. */
export function InstrumentLines({ view, reload, reloading }: { view: LabView; reload: () => void; reloading: boolean }) {
  return (
    <div className="floor-instruments" role="group" aria-label="What the house reads">
      <div className="between">
        <span className="row" style={{ gap: 10 }}>
          <Chip tone="blue"><Dot color="var(--blue-text)" />{statusWords(view)}</Chip>
          <span className="small faint">read {ago(view.generated_at, Date.now())}</span>
        </span>
        <Button small variant="quiet" onClick={reload} disabled={reloading}>{reloading ? "Reading…" : "Read again"}</Button>
      </div>
      {view.instruments.length === 0 ? (
        <span className="muted">The server named no instruments.</span>
      ) : (
        <div className="grid2" style={{ gap: "6px 32px" }}>
          {view.instruments.map((line) => (
            <div key={line.key} className="ins-line small">
              <span className="name">
                <Dot color={stateColour(line.state)} />
                {line.label}
                <span className="sr-only"> ({stateWord(line.state)})</span>
              </span>
              <span className="mono muted">{line.detail}</span>
            </div>
          ))}
        </div>
      )}
      {view.unembedded_note ? <span className="small faint">{view.unembedded_note}</span> : null}
    </div>
  );
}

/** What is kept, as counts. A row is a link: it opens that table in the Database below. */
export function RecordsTable({ view, card }: { view: LabView; card: HomeCardOk }) {
  const rows = recordRows(view.counts, card.mind.name, card.mind.pronouns);
  const linkTo = useSectionLink(RECORDS_KEYS, "#database");
  return (
    <Table caption="What is kept">
      <thead><tr><th scope="col">Kind</th><th scope="col">Count</th><th scope="col">What it is</th></tr></thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key}>
            <td>
              <Link className="rowlink" to={linkTo({ table: row.table })} aria-label={`${row.label}: ${row.value}. Open in the database.`}>{row.label}</Link>
            </td>
            <td className="m">{row.value}</td>
            <td className="muted">{row.what}</td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}
