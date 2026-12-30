import { useEffect, useId, useRef, useState, type JSX, type KeyboardEvent, type MouseEvent } from "react";
import { cn, formatDay, formatHour, formatShare } from "../../lib/utils";

export const CHART_PALETTE = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--chart-6)",
  "var(--chart-7)",
  "var(--chart-8)",
] as const;

export const CHART_OTHER_COLOR = "var(--chart-other)";

export function seriesColor(index: number, isOther?: boolean): string {
  if (isOther) return CHART_OTHER_COLOR;
  const length = CHART_PALETTE.length;
  const normalized = Number.isFinite(index) ? Math.trunc(index) : 0;
  return CHART_PALETTE[((normalized % length) + length) % length];
}

export interface ChartBucket {
  start: number;
  end: number;
}

export interface ChartSeries {
  id: string;
  label: string;
  /** A CSS color, normally one of the --chart-* tokens. */
  color: string;
  /** One value per bucket. Null means there was nothing to measure. */
  values: Array<number | null>;
  /** Second cue besides color, for readers who cannot tell the hues apart. */
  hatched?: boolean;
  dashed?: boolean;
}

export interface TimeChartProps {
  label: string;
  kind: "bars" | "lines";
  buckets: ChartBucket[];
  series: ChartSeries[];
  format: (value: number) => string;
  /** Receives the bucket, and the series when a specific segment was clicked. */
  onSelect?: (bucket: ChartBucket, seriesId?: string) => void;
  height?: number;
  /** Drops axes and legend for use inside a metric strip. */
  compact?: boolean;
  /** Adds a total row and simplifies crowded stacked-bar tooltips. */
  showTotal?: boolean;
  empty?: string;
}

function niceMax(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1;
  if (value >= 1 && value <= 2) return 2;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 1.5, 2, 2.5, 4, 5, 10].find((n) => n * power >= value) ?? 10;
  return step * power;
}

function bucketLabel({ start, end }: ChartBucket): string {
  const spanSecs = end - start + 1;
  if (spanSecs >= 86400) return formatDay(start);
  return `${formatDay(start)}, ${formatHour(start)}${spanSecs > 60 ? `–${formatHour(end + 1)}` : ""}`;
}

export function Legend({ series }: { series: ChartSeries[] }): JSX.Element {
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-1 text-meta text-muted">
      {series.map((item) => (
        <li key={item.id} className="inline-flex items-center gap-1.5">
          <Swatch series={item} />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

function Swatch({ series }: { series: ChartSeries }): JSX.Element {
  const background = series.hatched
    ? `repeating-linear-gradient(135deg, ${series.color} 0 2px, transparent 2px 3.5px)`
    : series.color;
  return (
    <span
      aria-hidden="true"
      className={cn("inline-block shrink-0 rounded-sm", series.dashed ? "h-0.5 w-3 opacity-70" : "size-2.5")}
      style={{ background }}
    />
  );
}

export function TimeChart({
  label,
  kind,
  buckets,
  series,
  format,
  onSelect,
  height = 180,
  compact = false,
  showTotal = false,
  empty = "No data in this window",
}: TimeChartProps): JSX.Element {
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);
  const hatch = useId().replace(/\W/g, "");

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const count = buckets.length;
  const totals = buckets.map((_, i) => series.reduce((sum, item) => sum + (item.values[i] ?? 0), 0));
  const measured = series.some((item) => item.values.some((value) => value !== null && (kind === "lines" || value > 0)));
  const peak =
    kind === "bars" ? Math.max(0, ...totals) : Math.max(0, ...series.flatMap((item) => item.values.map((v) => v ?? 0)));
  const max = niceMax(peak);

  const pad = compact ? { top: 2, right: 0, bottom: 2, left: 0 } : { top: 8, right: 8, bottom: 20, left: 48 };
  const plotW = Math.max(0, width - pad.left - pad.right);
  const plotH = height - pad.top - pad.bottom;
  const slot = count ? plotW / count : 0;
  const x = (i: number) => pad.left + slot * i;
  const y = (value: number) => pad.top + plotH * (1 - value / max);
  const bar = Math.max(1, Math.min(24, slot - (slot > 6 ? 2 : 1)));

  const columnAt = (clientX: number): number | null => {
    const rect = frame.current?.getBoundingClientRect();
    if (!rect || !slot) return null;
    const i = Math.floor((clientX - rect.left - pad.left) / slot);
    return i >= 0 && i < count ? i : null;
  };
  const canOpen = (i: number | null): i is number => Boolean(onSelect) && i !== null && totals[i] > 0;
  // Reads the column from the click itself, because a tap may arrive without a pointer move.
  const openColumn = (event: MouseEvent) => {
    const i = columnAt(event.clientX);
    if (canOpen(i)) onSelect?.(buckets[i]);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const last = count - 1;
    const at = active ?? last;
    const next = { ArrowLeft: Math.max(0, at - 1), ArrowRight: Math.min(last, at + 1), Home: 0, End: last }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      setActive(next);
    } else if (event.key === "Enter" && canOpen(active)) {
      event.preventDefault();
      onSelect?.(buckets[active]);
    } else if (event.key === "Escape" && active !== null) {
      event.preventDefault();
      setActive(null);
    }
  };

  const everyTick = Math.max(1, Math.ceil(count / Math.max(2, Math.floor(plotW / 90))));
  const longRange = count > 0 && buckets[count - 1].end - buckets[0].start > 2 * 86400;
  const tipLeft = active === null ? 0 : x(active) + slot / 2;
  const tipFlips = tipLeft > width / 2;
  const tooltipSeries =
    active !== null && kind === "bars" && showTotal && series.length > 3
      ? series.filter((item) => {
          const value = item.values[active ?? 0];
          return value === null || value > 0;
        })
      : series;

  return (
    <div>
      <div
        ref={frame}
        className={cn("relative rounded-sm", canOpen(active) && "cursor-pointer")}
        style={{ height }}
        tabIndex={measured ? 0 : undefined}
        role="group"
        aria-label={`${label}. ${measured ? `Use the arrow keys to read each interval${onSelect ? " and Enter to open its requests" : ""}.` : empty}`}
        onPointerMove={(event) => setActive(columnAt(event.clientX))}
        onClick={openColumn}
        onPointerLeave={() => setActive(null)}
        onBlur={() => setActive(null)}
        onKeyDown={measured ? onKeyDown : undefined}
      >
        {width > 0 ? (
          <svg width={width} height={height} aria-hidden="true" className="block">
            <defs>
              {series
                .filter((item) => item.hatched)
                .map((item) => (
                  <pattern key={item.id} id={`${hatch}-${item.id}`} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                    <rect width="5" height="5" fill={item.color} fillOpacity="0.35" />
                    <rect width="2.5" height="5" fill={item.color} />
                  </pattern>
                ))}
            </defs>
            {compact
              ? null
              : [0, max / 2, max].map((tick) => (
                  <g key={tick}>
                    <line x1={pad.left} x2={width - pad.right} y1={y(tick)} y2={y(tick)} stroke="var(--chart-grid)" />
                    {measured ? (
                      <text x={pad.left - 8} y={y(tick) + 3.5} textAnchor="end" fontSize="10.5" fill="var(--muted)" className="tabular-nums">
                        {format(tick)}
                      </text>
                    ) : null}
                  </g>
                ))}
            {compact
              ? null
              : buckets.map((bucket, i) =>
                  i % everyTick === 0 && x(i) < width - 50 ? (
                    <text key={bucket.start} x={x(i)} y={height - 5} fontSize="10.5" fill="var(--muted)" className="tabular-nums">
                      {longRange ? formatDay(bucket.start) : formatHour(bucket.start)}
                    </text>
                  ) : null,
                )}
            {active !== null && measured ? (
              <rect x={x(active)} y={pad.top} width={slot} height={plotH} fill="var(--hover)" fillOpacity="0.7" />
            ) : null}
            {kind === "bars"
              ? buckets.map((bucket, i) => {
                  let base = pad.top + plotH;
                  return series.map((item) => {
                    const value = item.values[i] ?? 0;
                    if (!value) return null;
                    const full = Math.max(2, (value / max) * plotH);
                    base -= full;
                    return (
                      <rect
                        key={`${bucket.start}-${item.id}`}
                        data-series={item.id}
                        x={x(i) + (slot - bar) / 2}
                        y={base}
                        width={bar}
                        height={full > 3 ? full - 1 : full}
                        rx={bar > 5 && full > 5 ? 2 : 0}
                        fill={item.hatched ? `url(#${hatch}-${item.id})` : item.color}
                        onClick={
                          onSelect
                            ? (event) => {
                                event.stopPropagation();
                                onSelect(bucket, item.id);
                              }
                            : undefined
                        }
                      />
                    );
                  });
                })
              : series.map((item) => (
                  <g key={item.id} stroke={item.color} fill={item.color}>
                    {item.values.map((value, i) => {
                      if (value === null) return null;
                      const [cx, cy] = [x(i) + slot / 2, y(value)];
                      const next = item.values[i + 1];
                      const alone = item.values[i - 1] == null && next == null;
                      return (
                        <g key={buckets[i].start}>
                          {next == null ? null : (
                            <line x1={cx} y1={cy} x2={x(i + 1) + slot / 2} y2={y(next)} strokeWidth="2" strokeLinecap="round" strokeDasharray={item.dashed ? "2 4" : undefined} />
                          )}
                          {alone || active === i ? <circle cx={cx} cy={cy} r="3.5" stroke="var(--surface)" strokeWidth="1.5" /> : null}
                        </g>
                      );
                    })}
                  </g>
                ))}
          </svg>
        ) : null}
        {measured ? null : (
          <p className={cn("absolute inset-0 grid place-items-center text-table text-muted", compact && "text-meta")}>{empty}</p>
        )}
        {active !== null && measured ? (
          <div
            role="status"
            className="pointer-events-none absolute top-0 z-20 min-w-40 rounded-md border border-border bg-elevated px-2.5 py-2 text-meta"
            style={tipFlips ? { right: width - tipLeft + slot / 2 + 6 } : { left: tipLeft + slot / 2 + 6 }}
          >
            <p className="mb-1 whitespace-nowrap font-medium tabular-nums">{bucketLabel(buckets[active])}</p>
            {tooltipSeries.map((item) => (
              <p key={item.id} className="flex items-center gap-1.5 whitespace-nowrap">
                <Swatch series={item} />
                <span className="text-muted">{item.label}</span>
                <span className="ml-auto pl-3 font-mono tabular-nums">
                  {item.values[active] === null ? "—" : format(item.values[active] ?? 0)}
                </span>
              </p>
            ))}
            {kind === "bars" && showTotal ? (
              <p className="mt-1 flex items-center gap-1.5 whitespace-nowrap border-t border-border pt-1 font-medium">
                <span className="text-muted">Total</span>
                <span className="ml-auto pl-3 font-mono tabular-nums">{format(totals[active])}</span>
              </p>
            ) : null}
            {canOpen(active) ? <p className="mt-1 text-frost">Click to open these requests</p> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export interface DonutSlice {
  id: string;
  label: string;
  sublabel?: string;
  value: number;
  color: string;
  isOther?: boolean;
}

export interface DonutChartProps {
  label: string;
  slices: DonutSlice[];
  format: (value: number) => string;
  centerLabel?: string;
  onSelect?: (slice: DonutSlice) => void;
  size?: number;
  empty?: string;
  maxLegend?: number;
}

export function DonutChart({
  label,
  slices,
  format,
  centerLabel = "Total",
  onSelect,
  size = 152,
  empty = "No data in this window",
  maxLegend = 7,
}: DonutChartProps): JSX.Element {
  const [activeId, setActiveId] = useState<string | null>(null);
  const dimension = Math.max(1, size);
  const ringWidth = Math.max(4, Math.min(18, dimension * 0.12));
  const radius = Math.max(1, (dimension - ringWidth - 8) / 2);
  const circumference = 2 * Math.PI * radius;
  const ringSlices = slices.filter((slice) => Number.isFinite(slice.value) && slice.value > 0);
  const total = ringSlices.reduce((sum, slice) => sum + slice.value, 0);
  const activeSlice = slices.find((slice) => slice.id === activeId) ?? null;
  const legendSlices = slices.slice(0, Math.max(0, Math.trunc(maxLegend)));
  const share = (value: number) => formatShare(value, total);
  const sliceLabel = (slice: DonutSlice) =>
    `${slice.label}${slice.sublabel ? `, ${slice.sublabel}` : ""}: ${format(slice.value)}, ${share(slice.value)}`;
  const ringKeyboard = (event: KeyboardEvent<SVGCircleElement>, slice: DonutSlice) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    onSelect?.(slice);
  };

  if (total === 0) {
    return (
      <div className="relative mx-auto" style={{ width: dimension, height: dimension }} role="status" aria-label={label}>
        <svg width={dimension} height={dimension} viewBox={`0 0 ${dimension} ${dimension}`} aria-hidden="true">
          <circle
            cx={dimension / 2}
            cy={dimension / 2}
            r={radius}
            fill="none"
            stroke="var(--chart-grid)"
            strokeWidth={ringWidth}
          />
        </svg>
        <div className="absolute inset-0 grid place-items-center px-5 text-center text-meta text-muted">{empty}</div>
      </div>
    );
  }

  let offset = 0;
  return (
    <div className="@container min-w-0">
      <div className="flex min-w-0 flex-col items-center gap-3 @[320px]:flex-row @[320px]:items-center">
      <div className="relative shrink-0" style={{ width: dimension, height: dimension }}>
        <svg
          width={dimension}
          height={dimension}
          viewBox={`0 0 ${dimension} ${dimension}`}
          role="group"
          aria-label={label}
        >
          <g transform={`rotate(-90 ${dimension / 2} ${dimension / 2})`}>
            <circle
              cx={dimension / 2}
              cy={dimension / 2}
              r={radius}
              fill="none"
              stroke="var(--surface)"
              strokeWidth={ringWidth}
            />
            {ringSlices.map((slice) => {
              const length = (slice.value / total) * circumference;
              const gap = ringSlices.length > 1 ? Math.min(1.5, length) : 0;
              const dash = Math.max(0, length - gap);
              const dashOffset = -offset;
              offset += length;
              const isSingle = ringSlices.length === 1;
              const isActive = activeId === slice.id;
              const selectable = Boolean(onSelect && !slice.isOther);
              return (
                <circle
                  key={slice.id}
                  cx={dimension / 2}
                  cy={dimension / 2}
                  r={radius}
                  fill="none"
                  stroke={slice.color}
                  strokeWidth={isActive ? ringWidth + 2 : ringWidth}
                  strokeDasharray={isSingle ? undefined : `${dash} ${circumference - dash}`}
                  strokeDashoffset={isSingle ? undefined : dashOffset}
                  opacity={activeId === null || isActive ? 1 : 0.35}
                  tabIndex={selectable ? 0 : undefined}
                  role={selectable ? "button" : undefined}
                  aria-label={sliceLabel(slice)}
                  className={selectable ? "cursor-pointer" : undefined}
                  onMouseEnter={() => setActiveId(slice.id)}
                  onMouseLeave={() => setActiveId(null)}
                  onFocus={() => setActiveId(slice.id)}
                  onBlur={() => setActiveId(null)}
                  onClick={selectable ? () => onSelect?.(slice) : undefined}
                  onKeyDown={selectable ? (event) => ringKeyboard(event, slice) : undefined}
                />
              );
            })}
          </g>
        </svg>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-4 text-center" aria-live="polite">
          {activeSlice ? (
            <>
              <span className="text-title font-semibold tabular-nums">{format(activeSlice.value)}</span>
              <span className="text-meta text-muted">{share(activeSlice.value)}</span>
              <span className="mt-0.5 max-w-full truncate text-meta" title={activeSlice.label}>
                {activeSlice.label}
              </span>
            </>
          ) : (
            <>
              <span className="text-title font-semibold tabular-nums">{format(total)}</span>
              <span className="text-meta text-muted">{centerLabel}</span>
            </>
          )}
        </div>
      </div>
      <ul className="min-w-0 w-full flex-1 space-y-0.5" aria-label={`${label} legend`}>
        {legendSlices.map((slice) => {
          const isActive = activeId === slice.id;
          const selectable = Boolean(onSelect && !slice.isOther);
          return (
            <li key={slice.id}>
              <button
                type="button"
                className={cn(
                  "flex w-full items-center gap-2 rounded-sm px-1.5 py-1 text-left text-meta transition-colors hover:bg-hover focus-visible:bg-hover",
                  isActive && "bg-hover",
                  selectable ? "cursor-pointer" : "cursor-default",
                )}
                aria-label={sliceLabel(slice)}
                onMouseEnter={() => setActiveId(slice.id)}
                onMouseLeave={() => setActiveId(null)}
                onFocus={() => setActiveId(slice.id)}
                onBlur={() => setActiveId(null)}
                onClick={selectable ? () => onSelect?.(slice) : undefined}
              >
                <span
                  aria-hidden="true"
                  className="size-2.5 shrink-0 rounded-sm"
                  style={{ backgroundColor: slice.color }}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-foreground">{slice.label}</span>
                  {slice.sublabel ? <span className="block truncate text-muted">{slice.sublabel}</span> : null}
                </span>
                <span className="shrink-0 text-right font-mono tabular-nums">
                  <span className="block">{format(slice.value)}</span>
                  <span className="block text-muted">{share(slice.value)}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      </div>
    </div>
  );
}

export interface ComparisonSegment {
  id: string;
  label: string;
  value: number;
  color: string;
}

export interface ComparisonRow {
  id: string;
  label: string;
  sublabel?: string;
  value: number;
  shareTotal?: number;
  color?: string;
  segments?: ComparisonSegment[];
  meta?: string;
}

export interface ComparisonBarChartProps {
  label: string;
  rows: ComparisonRow[];
  format: (value: number) => string;
  onSelect?: (row: ComparisonRow) => void;
  empty?: string;
  maxRows?: number;
}

export function ComparisonBarChart({
  label,
  rows,
  format,
  onSelect,
  empty = "No data in this window",
  maxRows,
}: ComparisonBarChartProps): JSX.Element {
  const positive = (value: number) => (Number.isFinite(value) ? Math.max(0, value) : 0);
  const segmentsFor = (row: ComparisonRow) => row.segments?.filter((segment) => positive(segment.value) > 0) ?? [];
  const barValue = (row: ComparisonRow) => {
    const segmentTotal = segmentsFor(row).reduce((sum, segment) => sum + positive(segment.value), 0);
    return segmentTotal > 0 ? segmentTotal : positive(row.value);
  };
  const visibleRows = maxRows === undefined ? rows : rows.slice(0, Math.max(0, Math.trunc(maxRows)));
  const peak = Math.max(0, ...visibleRows.map(barValue));
  const grandTotal = rows.reduce((sum, row) => sum + positive(row.value), 0);

  if (visibleRows.length === 0 || peak <= 0) {
    return (
      <p className="py-4 text-center text-table text-muted" role="status" aria-label={label}>
        {empty}
      </p>
    );
  }

  return (
    <div className="space-y-0.5" role="group" aria-label={label}>
      {visibleRows.map((row, index) => {
        const value = positive(row.value);
        const share = formatShare(value, row.shareTotal ?? grandTotal);
        const width = Math.min(100, (barValue(row) / peak) * 100);
        const segments = segmentsFor(row);
        const segmentTotal = segments.reduce((sum, segment) => sum + positive(segment.value), 0);
        const color = row.color ?? seriesColor(index);
        const rowLabel = `${row.label}${row.sublabel ? `, ${row.sublabel}` : ""}: ${format(value)}, ${share}${row.meta ? `, ${row.meta}` : ""}`;
        const className = cn(
          "block w-full rounded-sm px-2 py-1.5 text-left transition-colors",
          onSelect && "cursor-pointer hover:bg-hover focus-visible:bg-hover",
        );
        const content = (
          <>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-table text-foreground">{row.label}</p>
                {row.sublabel ? <p className="truncate text-meta text-muted">{row.sublabel}</p> : null}
              </div>
              <div className="shrink-0 text-right">
                <p className="font-mono text-meta tabular-nums">{format(value)}</p>
                <p className="text-meta text-muted">{share}</p>
                {row.meta ? <p className="text-meta text-muted">{row.meta}</p> : null}
              </div>
            </div>
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-hover" aria-hidden="true">
              <div className="flex h-full overflow-hidden rounded-full transition-[width] duration-300" style={{ width: `${width}%` }}>
                {segments.length > 0 && segmentTotal > 0 ? (
                  segments.map((segment) => (
                    <span
                      key={segment.id}
                      className="h-full shrink-0"
                      style={{
                        width: `${(positive(segment.value) / segmentTotal) * 100}%`,
                        backgroundColor: segment.color,
                      }}
                      title={`${segment.label}: ${format(segment.value)}`}
                    />
                  ))
                ) : (
                  <span className="h-full w-full" style={{ backgroundColor: color }} />
                )}
              </div>
            </div>
          </>
        );

        return onSelect ? (
          <button key={row.id} type="button" className={className} aria-label={rowLabel} onClick={() => onSelect(row)}>
            {content}
          </button>
        ) : (
          <div key={row.id} className={className}>
            {content}
          </div>
        );
      })}
    </div>
  );
}
