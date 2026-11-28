/**
 * The floor's Database: a read-only browser over a mind's tables. The server decides which tables, which
 * columns, which can be sorted and which states there are; this page offers exactly those and builds its
 * query from them. The address holds the table, page, sort, state and search, so the back button works and a
 * link can be shared. Nothing here edits a memory.
 */

import "../panels.css";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent } from "react";
import { Link } from "react-router-dom";
import { Button, Card, Chip, EmptyNote, ErrorNote, Label, Loading, Note, Table } from "../../kit";
import { isApiError } from "../../lib/apiCore";
import type { HomeCardOk } from "../../lib/types";
import { getRecordsIndex, getRecordsPage } from "../../lib/views/calls";
import { clampIndex, opensRow, samePage } from "../../lib/views/reading";
import {
  ariaSort, askOf, buildRecordsQuery, cellView, columnLabel, databaseLabel, defaultTable, groupTables, nextSort, rangeLabel, recordsParams, rowsLabel, sortWords, stateTone, withoutSort,
  type ColumnInfo, type RecordsAsk, type RecordsIndex, type RecordsPage, type TableInfo,
} from "../../lib/views/records";
import { RECORDS_KEYS, dbWhere } from "../../lib/views/floor";
import { useRoster } from "../../state/Roster";
import { useResource } from "../../state/useResource";
import { useSectionLink, useSectionParams } from "../floor/useSectionParams";
import { ReadingCard } from "./ReadingCard";

export function RecordsBody({ card }: { card: HomeCardOk }) {
  const [params, setParams] = useSectionParams(RECORDS_KEYS);
  const index = useResource((signal) => getRecordsIndex(card.slug, signal), [card.slug]);
  const name = card.mind.name;

  return (
    <>
      <Note>
        Read-only. Nothing here edits or deletes a memory; {name}&rsquo;s memories change only through {name}&rsquo;s own tools.
      </Note>
      {index.state === "loading" && <Loading>Listing {name}&rsquo;s tables…</Loading>}
      {index.state === "error" && <ErrorNote error={index.error} title="The tables could not be listed." onRetry={index.reload} />}
      {index.data && index.data.tables.length === 0 && <EmptyNote title="No tables are listed.">The server named no table for this mind.</EmptyNote>}
      {index.data && index.data.tables.length > 0 && <Browser card={card} index={index.data} params={params} setParams={setParams} />}
    </>
  );
}

function Browser({ card, index, params, setParams }: { card: HomeCardOk; index: RecordsIndex; params: URLSearchParams; setParams: (next: Record<string, string>, options?: { replace?: boolean }) => void }) {
  const ask = askOf(params);
  const table = ask.table && index.tables.some((t) => t.table === ask.table) ? ask.table : defaultTable(index.tables);
  const info = index.tables.find((t) => t.table === table) ?? null;
  const [last, setLast] = useState<RecordsPage | null>(null);

  const query = buildRecordsQuery(
    { ...ask, table },
    {
      tables: index.tables.map((t) => t.table),
      states: info?.states,
      columns: info?.columns,
      sortable: last && last.table === table ? last.columns.filter((c) => c.sortable).map((c) => c.key) : undefined,
      limits: index.limits,
    },
  );
  const key = JSON.stringify(query);
  const page = useResource<RecordsPage | null>(async (signal) => (query.table ? getRecordsPage(card.slug, query, signal) : null), [card.slug, key]);
  useEffect(() => {
    if (page.data) setLast(page.data);
  }, [page.data]);

  const go = (next: Partial<RecordsAsk>): void => setParams(recordsParams({ ...ask, table, ...next }));
  // An address that names a sort the server will not do (a bookmark of a column that cannot be sorted) opens the table in
  // its own order instead of on an error: the sort is dropped from the address, and the table is asked for again.
  const refusedSort = page.state === "error" && isApiError(page.error) && page.error.status === 400 ? withoutSort(ask) : null;
  useEffect(() => {
    if (refusedSort) setParams(recordsParams({ ...refusedSort, table }), { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refusedSort !== null, page.state]);

  return (
    <div className="db-split">
      <Tree index={index} current={table} />
      <Card flush className="table-card" aria-labelledby="tb">
        {info && (
          <p className="db-where">
            {dbWhere(info.group, info.label).map((part, i, all) => (
              <span key={i}>
                {i > 0 && <span className="db-sep" aria-hidden="true">›</span>}
                {i === all.length - 1 ? <b>{part}</b> : part}
              </span>
            ))}
          </p>
        )}
        {info && <Controls info={info} page={page.data} ask={ask} go={go} />}
        {page.state === "loading" && <div className="pad"><Loading>Reading {info?.label ?? "the table"}…</Loading></div>}
        {page.state === "error" && (
          <div className="pad">
            <ErrorNote error={page.error} title="That could not be read." onRetry={page.reload} />
            <div style={{ marginTop: 8 }}><Button small onClick={() => setParams(recordsParams({ ...ask, table, page: 1, sort: null, dir: null, state: null, q: "" }))}>Clear sort, filter and search</Button></div>
          </div>
        )}
        {page.data && <Rows page={page.data} card={card} go={go} />}
        {page.data && <Pager page={page.data} go={go} />}
      </Card>
    </div>
  );
}

function Tree({ index, current }: { index: RecordsIndex; current: string | null }) {
  const linkTo = useSectionLink(RECORDS_KEYS);
  const groups = groupTables(index.tables);
  const currentGroup = index.tables.find((t) => t.table === current)?.group;
  return (
    <Card className="tree-card" aria-label="Tables">
      <Label>{databaseLabel(index)}</Label>
      <ul className="tree">
        {groups.map(({ group, tables }) => (
          <li key={group}>
            <details open={group === currentGroup ? true : undefined}>
              <summary>{group}</summary>
              <ul>
                {tables.map((t) => (
                  <li key={t.table}>
                    <Link to={linkTo({ table: t.table })} aria-current={t.table === current ? "page" : undefined}>
                      <span>{t.label}</span>
                      <span className="faint">{rowsLabel(t.rows)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </details>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Controls({ info, page, ask, go }: { info: TableInfo; page: RecordsPage | null; ask: RecordsAsk; go: (next: Partial<RecordsAsk>) => void }) {
  const [draft, setDraft] = useState(ask.q);
  useEffect(() => setDraft(ask.q), [ask.q, info.table]);
  const states = page?.states ?? info.states;
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    go({ q: draft, page: 1 });
  };
  return (
    <div className="row pad" style={{ gap: 8 }}>
      <h3 id="tb" className="mono" style={{ margin: 0, fontWeight: 500, fontSize: 14 }}>{info.label}</h3>
      <Chip>{page && (page.q || page.state !== "all") ? `${rowsLabel(page.total)} of ${rowsLabel(info.rows)} rows` : `${rowsLabel(info.rows)} rows`}</Chip>
      <span style={{ flex: "1 1 auto" }} />
      <form onSubmit={submit} className="search" role="search">
        <span aria-hidden="true">⌕</span>
        <input
          type="search"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="Search"
          aria-label={`Search ${info.label}`}
          maxLength={100}
        />
      </form>
      {states.length > 1 && (
        <label className="row" style={{ gap: 6 }}>
          <span className="sr-only">State</span>
          <select className="select" value={page?.state ?? ask.state ?? "all"} onChange={(e) => go({ state: e.target.value, page: 1 })}>
            {states.map((s) => <option key={s} value={s}>{s === "all" ? "all states" : s}</option>)}
          </select>
        </label>
      )}
    </div>
  );
}

function Rows({ page, card, go }: { page: RecordsPage; card: HomeCardOk; go: (next: Partial<RecordsAsk>) => void }) {
  const { nowMs } = useRoster();
  // The row being read, and the page it was opened on: if the table, page or order beneath it changes, the card is closed.
  const [open, setOpen] = useState<{ index: number; page: RecordsPage } | null>(null);
  const rowEls = useRef<Array<HTMLTableRowElement | null>>([]);
  const lastRead = useRef(0);
  const reading = open && samePage(open.page, page) ? clampIndex(open.index, page.rows.length) : null;
  if (reading !== null) lastRead.current = reading;
  useEffect(() => {
    if (open && reading === null) setOpen(null);
  }, [open, reading]);

  if (page.rows.length === 0) {
    return (
      <div className="pad">
        <span className="muted">{page.q || page.state !== "all" ? "No rows match that." : "This table has no rows yet."}</span>
      </div>
    );
  }
  const read = (index: number): void => setOpen({ index, page });
  const onRowClick = (index: number) => (event: MouseEvent<HTMLTableRowElement>): void => {
    // Selecting words to copy them is not asking to open the row.
    if (event.defaultPrevented || (window.getSelection()?.toString() ?? "") !== "") return;
    read(index);
  };
  const onRowKey = (index: number) => (event: KeyboardEvent<HTMLTableRowElement>): void => {
    if (event.target !== event.currentTarget || !opensRow(event.key) || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    read(index);
  };
  return (
    <>
      <Table caption={`${page.label}, ${rangeLabel(page)}. Press Enter on a row to read it.`}>
        <thead>
          <tr>
            {page.columns.map((c) => <Head key={c.key} column={c} page={page} go={go} />)}
          </tr>
        </thead>
        <tbody>
          {page.rows.map((row, i) => (
            <tr key={i} ref={(el) => { rowEls.current[i] = el; }} className="openable" tabIndex={0} onClick={onRowClick(i)} onKeyDown={onRowKey(i)}>
              {page.columns.map((c) => {
                const v = cellView(row[c.key] ?? null, c, nowMs, card.mind.timezone, page.long_text_cut_at);
                if (v.kind === "state") return <td key={c.key}><Chip tone={stateTone(v.text)}>{v.text}</Chip></td>;
                // The table's own words (the server flagged the column) get their own wide, wrapping column, however short this row's text is.
                const kind = c.long && v.kind !== "empty" ? "long" : v.kind;
                return (
                  <td key={c.key} className={kind === "mono" ? "m" : kind === "long" ? "long" : kind === "empty" ? "empty-cell" : undefined}>
                    {v.text}
                    {v.cut && <span className="faint"> … cut at {page.long_text_cut_at.toLocaleString("en-GB")} characters</span>}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </Table>
      {reading !== null && (
        <ReadingCard
          page={page}
          index={reading}
          card={card}
          nowMs={nowMs}
          onIndex={(index) => setOpen({ index, page })}
          onClose={() => setOpen(null)}
          returnFocus={() => rowEls.current[lastRead.current] ?? null}
        />
      )}
    </>
  );
}

function Head({ column, page, go }: { column: ColumnInfo; page: RecordsPage; go: (next: Partial<RecordsAsk>) => void }) {
  const sort = ariaSort(page, column);
  return (
    <th scope="col" aria-sort={column.sortable ? sort : undefined}>
      {column.sortable ? (
        <button type="button" onClick={() => go({ ...nextSort(page, column), page: 1 })}>
          {columnLabel(column.key)}
          <span aria-hidden="true">{sort === "ascending" ? "↑" : sort === "descending" ? "↓" : ""}</span>
        </button>
      ) : (
        columnLabel(column.key)
      )}
    </th>
  );
}

function Pager({ page, go }: { page: RecordsPage; go: (next: Partial<RecordsAsk>) => void }) {
  return (
    <div className="between small muted card-foot" style={{ borderTop: "1px solid var(--line)" }}>
      <span>{rangeLabel(page)} · {sortWords(page)}</span>
      <span className="row" style={{ gap: 6 }}>
        <span>page {page.page} of {page.pages.toLocaleString("en-GB")}</span>
        <Button small disabled={page.page <= 1} onClick={() => go({ page: page.page - 1 })}>Previous</Button>
        <Button small disabled={page.page >= page.pages} onClick={() => go({ page: page.page + 1 })}>Next</Button>
      </span>
    </div>
  );
}
