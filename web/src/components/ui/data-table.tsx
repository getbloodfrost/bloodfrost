import type * as React from "react";
import { useState, type JSX } from "react";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight } from "lucide-react";
import { cn, formatNumber } from "../../lib/utils";
import { Button } from "./button";
import { useMediaQuery } from "./drawer";
import { ErrorState, Skeleton } from "./feedback";
import { RowMenu, type MenuAction } from "./menu";

export interface Column<T> {
  id: string;
  header: string;
  cell: (row: T) => React.ReactNode;
  /** Makes the column sortable by the returned value. */
  sort?: (row: T) => string | number;
  numeric?: boolean;
  /** Width and container-query visibility, such as "w-24 hidden @3xl:table-cell". */
  className?: string;
  /** Placement on phone cards: beside the title, or sharing one line with other short values. */
  card?: "head" | "short";
}

export interface DataTableProps<T> {
  label: string;
  columns: Array<Column<T>>;
  rows: T[];
  rowKey: (row: T) => number | string;
  /** Names a row for its open button and its actions menu. */
  rowLabel: (row: T) => string;
  onRowClick?: (row: T) => void;
  selected?: number | string;
  actions?: (row: T) => MenuAction[];
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  empty: React.ReactNode;
  /** Shown beside the paging controls. */
  summary?: React.ReactNode;
  /** Server paging. Without it, long lists page in the browser. */
  more?: { available: boolean; loading: boolean; load: () => void };
  className?: string;
}

const PAGE = 50;

export function DataTable<T>({
  label,
  columns,
  rows,
  rowKey,
  rowLabel,
  onRowClick,
  selected,
  actions,
  loading = false,
  error,
  onRetry,
  empty,
  summary,
  more,
  className,
}: DataTableProps<T>): JSX.Element {
  const wide = useMediaQuery("(min-width: 640px)");
  const [sort, setSort] = useState<{ id: string; desc: boolean } | null>(null);
  const [page, setPage] = useState(0);

  const by = columns.find((column) => column.id === sort?.id)?.sort;
  const sorted = by
    ? [...rows].sort((a, b) => {
        const [x, y] = [by(a), by(b)];
        const order = typeof x === "string" && typeof y === "string" ? x.localeCompare(y) : Number(x) - Number(y);
        return sort?.desc ? -order : order;
      })
    : rows;
  const pages = more ? 1 : Math.max(1, Math.ceil(sorted.length / PAGE));
  const at = Math.min(page, pages - 1);
  const visible = more ? sorted : sorted.slice(at * PAGE, (at + 1) * PAGE);

  const toggleSort = (column: Column<T>) => {
    setPage(0);
    setSort((prev) => {
      if (prev?.id !== column.id) return { id: column.id, desc: Boolean(column.numeric) };
      return prev.desc === Boolean(column.numeric) ? { id: column.id, desc: !prev.desc } : null;
    });
  };

  const open = (row: T, content: React.ReactNode) =>
    onRowClick ? (
      <button
        type="button"
        aria-label={`Open ${rowLabel(row)}`}
        className="block w-full min-w-0 truncate rounded-sm text-left"
        onClick={(event) => {
          event.stopPropagation();
          onRowClick(row);
        }}
      >
        {content}
      </button>
    ) : (
      content
    );

  let body: JSX.Element;
  if (error && !rows.length) {
    body = <ErrorState error={error} onRetry={onRetry} />;
  } else if (loading) {
    body = (
      <div role="status" aria-label={`Loading ${label.toLowerCase()}`}>
        {[72, 54, 64, 48].map((width) => (
          <div key={width} className="flex h-10 items-center gap-6 border-b border-border px-3 last:border-0">
            <Skeleton className="w-20" />
            <span className="flex-1">
              <span className="block" style={{ width: `${width}%` }}>
                <Skeleton />
              </span>
            </span>
            <Skeleton className="w-16" />
          </div>
        ))}
      </div>
    );
  } else if (!rows.length) {
    body = <>{empty}</>;
  } else if (wide) {
    body = (
      <table aria-label={label} className="w-full table-fixed border-separate border-spacing-0 text-left text-table">
        <thead>
          <tr>
            {columns.map((column) => {
              const active = sort?.id === column.id;
              return (
                <th
                  key={column.id}
                  scope="col"
                  aria-sort={active ? (sort.desc ? "descending" : "ascending") : undefined}
                  className={cn(
                    "sticky top-0 z-10 h-8 truncate border-b border-border bg-surface px-3 text-meta font-medium text-muted",
                    column.numeric && "text-right",
                    column.className,
                  )}
                >
                  {column.sort ? (
                    <button
                      type="button"
                      onClick={() => toggleSort(column)}
                      className={cn("inline-flex max-w-full items-center gap-1 rounded-sm hover:text-foreground", active && "text-foreground")}
                    >
                      <span className="truncate">{column.header}</span>
                      {active ? (
                        sort.desc ? <ArrowDown className="size-3 shrink-0" aria-hidden="true" /> : <ArrowUp className="size-3 shrink-0" aria-hidden="true" />
                      ) : null}
                    </button>
                  ) : (
                    column.header
                  )}
                </th>
              );
            })}
            {actions ? (
              <th scope="col" className="sticky top-0 z-10 w-11 border-b border-border bg-surface">
                <span className="sr-only">Actions</span>
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody className="[&>tr:last-child>td]:border-b-0">
          {visible.map((row) => {
            const id = rowKey(row);
            const current = selected === id;
            return (
              <tr
                key={id}
                data-row={id}
                aria-selected={onRowClick ? current : undefined}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                className={cn(
                  "group scroll-mt-10",
                  onRowClick && "cursor-pointer",
                  current ? "bg-frost/10" : "hover:bg-hover/50",
                )}
              >
                {columns.map((column, i) => (
                  <td
                    key={column.id}
                    className={cn(
                      "h-10 truncate border-b border-border px-3",
                      column.numeric && "text-right font-mono tabular-nums",
                      i === 0 && current && "shadow-[inset_2px_0_0_var(--frost)]",
                      column.className,
                    )}
                  >
                    {i === 0 ? open(row, column.cell(row)) : column.cell(row)}
                  </td>
                ))}
                {actions ? (
                  <td className="border-b border-border px-2 text-right" onClick={(event) => event.stopPropagation()}>
                    <RowMenu label={`Actions for ${rowLabel(row)}`} actions={actions(row)} />
                  </td>
                ) : null}
              </tr>
            );
          })}
        </tbody>
      </table>
    );
  } else {
    const [first, ...rest] = columns;
    const head = rest.filter((column) => column.card === "head");
    const lines = rest.filter((column) => !column.card);
    const short = rest.filter((column) => column.card === "short");
    body = (
      <ul aria-label={label} className="divide-y divide-border">
        {visible.map((row) => {
          const id = rowKey(row);
          return (
            <li key={id} data-row={id} className={cn("px-3 py-2.5 text-table", selected === id && "bg-frost/10")}>
              <div className="flex min-h-7 items-center justify-between gap-2">
                <div className="min-w-0 flex-1 text-body font-medium">{open(row, first.cell(row))}</div>
                {head.map((column) => (
                  <div key={column.id} className="shrink-0">{column.cell(row)}</div>
                ))}
                {actions ? <RowMenu label={`Actions for ${rowLabel(row)}`} actions={actions(row)} /> : null}
              </div>
              <dl className="mt-1 grid grid-cols-[minmax(5rem,auto)_minmax(0,1fr)] items-center gap-x-3 gap-y-1">
                {lines.map((column) => (
                  <div key={column.id} className="contents">
                    <dt className="text-meta text-muted">{column.header}</dt>
                    <dd className="min-w-0 truncate">{column.cell(row)}</dd>
                  </div>
                ))}
              </dl>
              {short.length ? (
                <dl className="mt-1 flex flex-wrap gap-x-5">
                  {short.map((column) => (
                    <div key={column.id} className="flex items-baseline gap-2">
                      <dt className="text-meta text-muted">{column.header}</dt>
                      <dd className="tabular-nums">{column.cell(row)}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
            </li>
          );
        })}
      </ul>
    );
  }

  const paged = pages > 1;
  return (
    <div className={cn("@container min-w-0 overflow-clip rounded-md border border-border bg-surface", className)}>
      {body}
      {!loading && rows.length > 0 && (summary || paged || more?.available) ? (
        <div className="flex min-h-10 flex-wrap items-center justify-between gap-2 border-t border-border px-3 py-1.5 text-meta text-muted">
          <span className="tabular-nums">
            {paged
              ? `${formatNumber(at * PAGE + 1)}–${formatNumber(Math.min(sorted.length, (at + 1) * PAGE))} of ${formatNumber(sorted.length)}`
              : summary}
          </span>
          {paged ? (
            <span className="flex gap-1">
              <Button size="sm" variant="ghost" disabled={at === 0} onClick={() => setPage(at - 1)}>
                <ChevronLeft aria-hidden="true" />
                Prev
              </Button>
              <Button size="sm" variant="ghost" disabled={at >= pages - 1} onClick={() => setPage(at + 1)}>
                Next
                <ChevronRight aria-hidden="true" />
              </Button>
            </span>
          ) : more?.available ? (
            <Button size="sm" disabled={more.loading} onClick={more.load}>
              {more.loading ? "Loading…" : "Load more"}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
