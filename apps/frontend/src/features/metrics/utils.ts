export function stripPrefix(name: string): string {
  return name.replace(/^mentishub_/, "");
}

export function metricCategory(
  name: string,
  metadata?: { type?: string; help?: string },
): "chart" | "stat" | "skip" {
  const type = metadata?.type;
  const help = metadata?.help ?? "";

  if (name.endsWith("_bucket") || name.endsWith("_count")) return "skip";
  if (help.startsWith("[state]")) return "skip";

  if (type === "counter" || name.endsWith("_total")) return "stat";

  return "chart";
}

export function formatMetricName(name: string): string {
  const words = stripPrefix(name)
    .replace(/^fl_(?:server|client|node)_/, "")
    .replace(/_seconds_sum$/, " (s)")
    .replace(/_seconds$/, " (s)")
    .replace(/_/g, " ")
    .split(" ");
  return words
    .map((w) => /^(cpu|gpu)$/i.test(w) ? w.toUpperCase() : (/^\w/.test(w) ? w[0].toUpperCase() + w.slice(1) : w))
    .join(" ");
}

export function fmtPct(v: number | null): string {
  if (v === null) return "—";
  return `${(v * 100).toFixed(1)}%`;
}

export function fmtLoss(v: number | null): string {
  if (v === null) return "—";
  return v.toFixed(4);
}

export function fmtNum(v: number): string {
  return v >= 1_000_000
    ? `${(v / 1_000_000).toFixed(1)}M`
    : v >= 1_000
      ? `${(v / 1_000).toFixed(1)}K`
      : String(v);
}

export function isActive(lastTs: number): boolean {
  return Date.now() / 1000 - lastTs < 20;
}

/**
 * Display unit inferred from a raw (prefix-stripped) Prometheus metric name.
 * Values stay raw; the unit only drives formatting for display and export.
 */
export type ChartUnit = "bytes" | "bytesPerSecond" | "percent" | "seconds" | "plain";

export function inferMetricUnit(name: string): ChartUnit {
  const metric = stripPrefix(name).toLowerCase();
  if (metric.endsWith("_bytes_per_second")) return "bytesPerSecond";
  if (/(^|[^a-z])bytes?$/.test(metric)) return "bytes";
  if (metric.includes("_seconds") || metric.includes("_duration")) return "seconds";
  if (
    metric.includes("accuracy") ||
    metric.endsWith("_ratio") ||
    metric.endsWith("_percent") ||
    metric.endsWith("_percentage") ||
    metric.endsWith("_utilization")
  ) {
    return "percent";
  }
  return "plain";
}

function formatDecimal(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)}B`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (abs >= 10_000) return `${(value / 1_000).toFixed(1)}K`;
  if (Number.isInteger(value)) return String(value);
  if (abs >= 10) return value.toFixed(1);
  return value.toFixed(2);
}

function formatBytes(value: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let scaled = value;
  let index = 0;
  while (Math.abs(scaled) >= 1024 && index < units.length - 1) {
    scaled /= 1024;
    index += 1;
  }
  const digits = index === 0 ? 0 : Math.abs(scaled) >= 100 ? 0 : Math.abs(scaled) >= 10 ? 1 : 2;
  return `${scaled.toFixed(digits)} ${units[index]}`;
}

/** Format a raw metric value for on-screen and SVG display. Never used for CSV. */
export function formatChartValue(value: number | null | undefined, unit: ChartUnit): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  switch (unit) {
    case "bytes":
      return formatBytes(value);
    case "bytesPerSecond":
      return `${formatBytes(value)}/s`;
    case "percent":
      return `${(value * 100).toFixed(1)}%`;
    case "seconds":
      return `${formatDecimal(value)}s`;
    default:
      return formatDecimal(value);
  }
}

/** Human-readable unit hint for chart headers and SVG exports. */
export function chartUnitLabel(unit: ChartUnit): string {
  switch (unit) {
    case "bytes":
      return "size (KiB / MiB / GiB)";
    case "bytesPerSecond":
      return "throughput (KiB / MiB / GiB per second)";
    case "percent":
      return "ratio, shown as %";
    case "seconds":
      return "seconds (s)";
    default:
      return "";
  }
}

/** Raw measurement unit, used to annotate CSV headers without converting values. */
export function chartRawUnit(unit: ChartUnit): string {
  switch (unit) {
    case "bytes":
      return "bytes";
    case "bytesPerSecond":
      return "bytes/second";
    case "percent":
      return "ratio";
    case "seconds":
      return "seconds";
    default:
      return "";
  }
}

export interface RoundMarkerPoint {
  t: number;
  round: number;
}

function tsToRound(t: number, markers: RoundMarkerPoint[]): number | null {
  let result: number | null = null;
  for (const m of markers) {
    if (t >= m.t) result = m.round;
    else break;
  }
  return result;
}

/**
 * Collapse timestamped points into one row per round, keeping each field's
 * latest available value so a sparse sample for one actor never discards the
 * other actors sampled earlier in the same round. Values are copied verbatim.
 */
export function aggregateByRound(
  data: Record<string, number | null | string>[],
  markers: RoundMarkerPoint[],
): Record<string, number | null | string>[] {
  const rows = new Map<number, Record<string, number | null | string>>();
  const lastSeenAt = new Map<number, Record<string, number>>();
  for (const point of data) {
    const t = Number(point.t);
    const round = tsToRound(t, markers);
    if (round === null) continue;
    const row = rows.get(round) ?? { _round: round, t };
    const seenAt = lastSeenAt.get(round) ?? {};
    for (const [key, value] of Object.entries(point)) {
      if (key === "t" || value === null || value === undefined) continue;
      const previous = seenAt[key];
      if (previous === undefined || t >= previous) {
        row[key] = value;
        seenAt[key] = t;
      }
    }
    row.t = Math.max(Number(row.t), t);
    rows.set(round, row);
    lastSeenAt.set(round, seenAt);
  }
  return Array.from(rows.values()).sort((a, b) => Number(a._round) - Number(b._round));
}
