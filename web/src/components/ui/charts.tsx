import { useEffect, useId, useRef, useState, type JSX, type KeyboardEvent, type MouseEvent } from "react";
import { cn, formatDay, formatHour } from "../../lib/utils";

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
  empty?: string;
}

function niceMax(value: number): number {
  if (value <= 2) return 2;
  const power = 10 ** Math.floor(Math.log10(value));
  const step = [1, 2, 4, 5, 10].find((n) => n * power >= value) ?? 10;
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
            {series.map((item) => (
              <p key={item.id} className="flex items-center gap-1.5 whitespace-nowrap">
                <Swatch series={item} />
                <span className="text-muted">{item.label}</span>
                <span className="ml-auto pl-3 font-mono tabular-nums">
                  {item.values[active] === null ? "—" : format(item.values[active] ?? 0)}
                </span>
              </p>
            ))}
            {canOpen(active) ? <p className="mt-1 text-frost">Click to open these requests</p> : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
