import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { Button } from "@/components/ui/button";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, ReferenceLine } from "recharts";
import { Download, FileSpreadsheet } from "lucide-react";
import { useMemo, useRef } from "react";
import {
  aggregateByRound,
  chartRawUnit,
  chartUnitLabel,
  formatChartValue,
  inferMetricUnit,
} from "../utils";

export interface RoundMarker {
  t: number;
  round: number;
}

function sanitizeFilename(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

function downloadBlob(content: BlobPart, filename: string, type: string): void {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function csvEscape(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = String(value);
  const safe = typeof value === "string" && /^[=+@\-\t\r]/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function toCsv(
  rows: Record<string, number | null | string>[],
  columns: { key: string; label: string }[],
): string {
  return [
    columns.map((column) => csvEscape(column.label)).join(","),
    ...rows.map((row) => columns.map((column) => csvEscape(row[column.key])).join(",")),
  ].join("\n");
}

function actorLabel(config: ChartConfig, key: string): string {
  const label = (config[key] as { label?: unknown } | undefined)?.label;
  return typeof label === "string" && label ? label : key;
}

function configColor(config: ChartConfig, key: string): string {
  const color = (config[key] as { color?: unknown } | undefined)?.color;
  return typeof color === "string" ? color : "#888888";
}

/** Resolve a CSS custom property color (e.g. `var(--amber-primary)`) to a literal value. */
function cssColor(color: string): string {
  if (!color.startsWith("var(") || typeof window === "undefined") return color;
  const name = color.slice(4, -1).trim();
  const value = window.getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || "#888888";
}

function inlineSvgStyles(source: SVGSVGElement, target: SVGSVGElement): void {
  const sourceNodes = [source, ...Array.from(source.querySelectorAll("*"))];
  const targetNodes = [target, ...Array.from(target.querySelectorAll("*"))];
  const properties = [
    "fill",
    "stroke",
    "stroke-width",
    "stroke-dasharray",
    "font-family",
    "font-size",
    "font-weight",
    "opacity",
  ];

  sourceNodes.forEach((node, index) => {
    const targetNode = targetNodes[index] as SVGElement | undefined;
    if (!targetNode) return;
    const style = window.getComputedStyle(node as Element);
    for (const property of properties) {
      const value = style.getPropertyValue(property);
      if (value) targetNode.style.setProperty(property, value);
    }
  });
}

export function TrendChart({
  title,
  description,
  data,
  lines,
  config,
  metricName,
  roundMarkers,
  xAxis = "time",
}: {
  title: string;
  description?: string;
  data: Record<string, number | null | string>[];
  lines: { key: string; color: string }[];
  config: ChartConfig;
  /** Raw, prefix-stripped metric name; used only to infer the display unit. */
  metricName?: string;
  roundMarkers?: RoundMarker[];
  xAxis?: "time" | "round";
}) {
  const chartRef = useRef<HTMLDivElement>(null);
  const useRounds = xAxis === "round" && (roundMarkers?.length ?? 0) > 0;
  const unit = inferMetricUnit(metricName ?? title);
  // formatMetricName already appends "(s)" to seconds metrics; avoid doubling it.
  const unitLabel = unit === "seconds" && title.includes("(s)") ? "" : chartUnitLabel(unit);

  const chartData = useMemo(
    () => (useRounds ? aggregateByRound(data, roundMarkers!) : data),
    [data, roundMarkers, useRounds],
  );

  const roundAtTs = !useRounds && roundMarkers
    ? new Map(roundMarkers.map((m) => [m.t, m.round]))
    : undefined;
  const filename = sanitizeFilename(title) || "trend-chart";
  const rawUnit = chartRawUnit(unit);
  const csvColumns = useMemo(() => {
    return [
      ...(useRounds ? [{ key: "_round", label: "round" }] : []),
      { key: "t", label: "timestamp" },
      ...lines.map((line) => {
        const actor = actorLabel(config, line.key);
        return { key: line.key, label: rawUnit ? `${actor} (${rawUnit})` : actor };
      }),
    ];
  }, [config, lines, rawUnit, useRounds]);

  if (data.length < 2) return null;

  const legendItems = lines.map(({ key, color }) => ({ key, color, label: actorLabel(config, key) }));

  function handleExportCsv(): void {
    downloadBlob(
      toCsv(chartData, csvColumns),
      `${filename}.csv`,
      "text/csv;charset=utf-8",
    );
  }

  function handleExportSvg(): void {
    const svg = chartRef.current?.querySelector("svg");
    if (!svg) return;

    const clone = svg.cloneNode(true) as SVGSVGElement;
    inlineSvgStyles(svg, clone);
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");

    const { width, height } = svg.getBoundingClientRect();

    const vbParts = (svg.getAttribute("viewBox") ?? "").split(/\s+/).map(Number);
    const [vbX, vbY, vbW, vbH] = vbParts.length === 4 ? vbParts : [0, 0, width, height];
    // CSS pixels to viewBox units; keeps text and padding proportional.
    const toViewBoxUnits = (value: number) => (width > 0 && vbW > 0 ? (value * vbW) / width : value);

    const textFill = "#374151";
    clone.querySelectorAll("text").forEach((text) => {
      text.style.fill = textFill;
      text.style.fontFamily = "monospace";
    });

    const renderedColors = Array.from(
      clone.querySelectorAll("path.recharts-line-curve"),
    ).map(
      (path) =>
        (path as SVGPathElement).style.stroke ||
        (path as SVGPathElement).getAttribute("stroke") ||
        "",
    );
    const resolvedLegendColors = legendItems.map(
      ({ color }, index) => renderedColors[index] || cssColor(color),
    );

    const headerHeight = toViewBoxUnits(30);
    const legendRowHeight = toViewBoxUnits(14);
    const legendItemWidth = toViewBoxUnits(130);
    const legendColumns = Math.max(1, Math.floor(vbW / legendItemWidth));
    const legendRows = Math.ceil(legendItems.length / legendColumns);
    const legendHeight = legendItems.length > 0 ? legendRows * legendRowHeight + toViewBoxUnits(6) : 0;

    // Shift the cloned chart down to leave room for the title header.
    const content = document.createElementNS("http://www.w3.org/2000/svg", "g");
    content.setAttribute("transform", `translate(0, ${headerHeight})`);
    while (clone.firstChild) content.appendChild(clone.firstChild);
    clone.appendChild(content);

    const header = document.createElementNS("http://www.w3.org/2000/svg", "text");
    header.setAttribute("x", String(vbX + toViewBoxUnits(4)));
    header.setAttribute("y", String(vbY + toViewBoxUnits(15)));
    header.setAttribute("font-family", "monospace");
    header.setAttribute("font-size", String(toViewBoxUnits(11)));
    header.setAttribute("font-weight", "600");
    header.setAttribute("fill", textFill);
    header.textContent = unitLabel ? `${title} — ${unitLabel}` : title;
    clone.appendChild(header);

    if (legendItems.length > 0) {
      const legend = document.createElementNS("http://www.w3.org/2000/svg", "g");
      legend.setAttribute(
        "transform",
        `translate(${vbX}, ${vbY + headerHeight + vbH + toViewBoxUnits(4)})`,
      );
      legendItems.forEach((item, index) => {
        const x = (index % legendColumns) * legendItemWidth;
        const y = Math.floor(index / legendColumns) * legendRowHeight;
        const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
        rect.setAttribute("x", String(x));
        rect.setAttribute("y", String(y + toViewBoxUnits(2)));
        rect.setAttribute("width", String(toViewBoxUnits(14)));
        rect.setAttribute("height", String(toViewBoxUnits(2.5)));
        rect.setAttribute("fill", resolvedLegendColors[index]);
        const text = document.createElementNS("http://www.w3.org/2000/svg", "text");
        text.setAttribute("x", String(x + toViewBoxUnits(18)));
        text.setAttribute("y", String(y + toViewBoxUnits(8)));
        text.setAttribute("font-size", String(toViewBoxUnits(9)));
        text.setAttribute("font-family", "monospace");
        text.setAttribute("fill", textFill);
        text.textContent = item.label;
        legend.appendChild(rect);
        legend.appendChild(text);
      });
      clone.appendChild(legend);
    }

    const viewBoxHeight = headerHeight + vbH + legendHeight;
    const background = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    background.setAttribute("x", String(vbX));
    background.setAttribute("y", String(vbY));
    background.setAttribute("width", String(vbW));
    background.setAttribute("height", String(viewBoxHeight));
    background.setAttribute("fill", "#ffffff");
    clone.insertBefore(background, clone.firstChild);
    clone.setAttribute("viewBox", `${vbX} ${vbY} ${vbW} ${viewBoxHeight}`);
    if (width && height && vbH > 0) {
      clone.setAttribute("width", String(Math.ceil(width)));
      clone.setAttribute("height", String(Math.ceil((height * viewBoxHeight) / vbH)));
    }

    const serializer = new XMLSerializer();
    const source = `<?xml version="1.0" encoding="UTF-8"?>\n${serializer.serializeToString(clone)}`;
    downloadBlob(source, `${filename}.svg`, "image/svg+xml;charset=utf-8");
  }

  return (
    <div
      className="group flex flex-col gap-2 p-4 rounded-sm border"
      style={{ background: "var(--surface-1)", borderColor: "var(--border-subtle)" }}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="break-words font-mono text-xs font-medium" style={{ color: "var(--text-primary)" }}>
            {title}
          </p>
          {(description || unitLabel) && (
            <p className="break-words font-mono text-[10px]" style={{ color: "var(--text-secondary)" }}>
              {[description, unitLabel].filter(Boolean).join(" · ")}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title="Export chart as SVG"
            aria-label={`Export ${title} as SVG`}
            onClick={handleExportSvg}
          >
            <Download />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title="Export chart data as CSV"
            aria-label={`Export ${title} data as CSV`}
            onClick={handleExportCsv}
          >
            <FileSpreadsheet />
          </Button>
        </div>
      </div>
      <ChartContainer ref={chartRef} config={config} className="h-48 w-full">
        <LineChart data={chartData} margin={{ top: 12, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--border-subtle)" strokeOpacity={0.3} />
          {!useRounds && roundMarkers?.map(({ t, round }) => (
            <ReferenceLine
              key={`r-${round}`}
              x={t}
              stroke="var(--text-secondary)"
              strokeDasharray="2 3"
              strokeOpacity={0.3}
              label={{
                value: `R${round}`,
                position: "top",
                fill: "var(--text-secondary)",
                fontSize: 8,
                fontFamily: "var(--font-mono)",
              }}
            />
          ))}
          <XAxis
            dataKey={useRounds ? "_round" : "t"}
            tickFormatter={useRounds
              ? (v: number) => `R${v}`
              : (v: number) => new Date(v * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })
            }
            tick={{ fontSize: 9, fill: "var(--text-secondary)", fontFamily: "var(--font-mono)" }}
            tickLine={false} axisLine={false} minTickGap={useRounds ? 20 : 60}
          />
          <YAxis
            tick={{ fontSize: 9, fill: "var(--text-secondary)", fontFamily: "var(--font-mono)" }}
            tickLine={false} axisLine={false} width={80}
            tickFormatter={(v: number) => formatChartValue(v, unit)}
          />
          <ChartTooltip
            content={
              <ChartTooltipContent
                formatter={(value, name) => {
                  const key = String(name);
                  const numeric = typeof value === "number" && Number.isFinite(value) ? value : null;
                  return (
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-[2px]"
                          style={{ background: cssColor(configColor(config, key)) }}
                        />
                        <span className="text-muted-foreground">{actorLabel(config, key)}</span>
                      </span>
                      <span className="font-mono font-medium tabular-nums">
                        {formatChartValue(numeric, unit)}
                      </span>
                    </div>
                  );
                }}
                labelFormatter={(v) => {
                  if (useRounds) return `Round ${v}`;
                  const ts = Number(v);
                  if (!Number.isFinite(ts) || ts < 1_000_000_000) return String(v);
                  const time = new Date(ts * 1000).toLocaleTimeString();
                  const round = roundAtTs?.get(ts);
                  return round ? `Round ${round} · ${time}` : time;
                }}
              />
            }
          />
          {lines.map(({ key, color }) => (
            <Line key={key} type="monotone" dataKey={key} stroke={color} strokeWidth={1.5} dot={false} isAnimationActive={false} connectNulls />
          ))}
        </LineChart>
      </ChartContainer>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {legendItems.map((item) => (
          <span
            key={item.key}
            className="flex min-w-0 items-center gap-1.5 font-mono text-[10px]"
            style={{ color: "var(--text-secondary)" }}
            title={item.label}
          >
            <span
              className="h-2 w-3 shrink-0 rounded-[1px]"
              style={{ background: item.color }}
            />
            <span className="truncate max-w-[14rem]">{item.label}</span>
          </span>
        ))}
      </div>
    </div>
  );
}
