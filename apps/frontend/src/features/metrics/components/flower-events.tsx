"use client";

import { useMemo, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { FileSpreadsheet } from "lucide-react";
import {
  flowerEventsCsv,
  flowerNodeLabel,
  summarizeFlowerRun,
  type FlowerRoundStatus,
  type FlowerRoundSummary,
  type TrainingEvent,
} from "@/features/training/api";

const RECENT_EVENT_LIMIT = 12;

const STATUS_VARIANT: Record<
  FlowerRoundStatus,
  "success" | "danger" | "amber" | "muted"
> = {
  completed: "success",
  failed: "danger",
  running: "amber",
  started: "muted",
};

const TIME_FORMAT = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

function downloadCsv(content: string): void {
  const blob = new Blob([content], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "flower-events.csv";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function RoundChip({ summary }: { summary: FlowerRoundSummary }) {
  const fit =
    summary.fitParticipants === 0
      ? "—"
      : `${summary.fitCompleted}/${summary.fitParticipants}`;
  const evaluate =
    summary.evaluateParticipants === 0
      ? "—"
      : `${summary.evaluateCompleted}/${summary.evaluateParticipants}`;

  return (
    <div
      className="flex flex-col gap-1 rounded-sm border px-3 py-2"
      style={{
        borderColor: "var(--border-subtle)",
        background: "var(--surface-1)",
      }}
    >
      <div className="flex items-center gap-2">
        <span
          className="font-mono text-[11px] font-bold tabular-nums"
          style={{ color: "var(--text-primary)" }}
        >
          Round {summary.round}
        </span>
        <Badge variant={STATUS_VARIANT[summary.status]}>{summary.status}</Badge>
      </div>
      <span
        className="font-mono text-[10px] tabular-nums"
        style={{ color: "var(--text-secondary)" }}
      >
        fit {fit} · eval {evaluate}
      </span>
    </div>
  );
}

function SummaryStat({ label, value }: { label: string; value: string }) {
  return (
    <div
      className="flex flex-col gap-0.5 px-4 py-3"
      style={{ background: "var(--surface-1)" }}
    >
      <span
        className="font-mono text-[9px] tracking-[0.08em] uppercase"
        style={{ color: "var(--text-secondary)" }}
      >
        {label}
      </span>
      <span
        className="font-mono text-[18px] font-bold tabular-nums"
        style={{ color: "var(--text-primary)", lineHeight: 1.1 }}
      >
        {value}
      </span>
    </div>
  );
}

export function FlowerEvents({
  events,
  nodeNameMap,
  loading = false,
  error = null,
  enabled = true,
}: {
  events: TrainingEvent[];
  nodeNameMap: Map<string, string>;
  loading?: boolean;
  error?: unknown;
  enabled?: boolean;
}) {
  const summary = useMemo(() => summarizeFlowerRun(events), [events]);
  const recent = useMemo(
    () => events.slice(-RECENT_EVENT_LIMIT),
    [events],
  );
  const hasEvents = events.length > 0;

  let body: ReactNode;
  if (enabled && loading && !hasEvents) {
    body = (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-24 w-full rounded-sm" />
        <p className="font-mono text-[11px]" style={{ color: "var(--text-secondary)" }}>
          Loading Flower lifecycle events…
        </p>
      </div>
    );
  } else if (enabled && !!error && !hasEvents) {
    body = (
      <p className="font-mono text-[11px]" style={{ color: "var(--text-secondary)" }}>
        Could not load Flower lifecycle events.
      </p>
    );
  } else if (!enabled && !hasEvents) {
    body = (
      <p className="font-mono text-[11px]" style={{ color: "var(--text-secondary)" }}>
        Flower lifecycle events are not collected for this run condition (C0/C2).
        FL App metrics, when enabled, are displayed separately.
      </p>
    );
  } else if (!hasEvents) {
    body = (
      <p className="font-mono text-[11px]" style={{ color: "var(--text-secondary)" }}>
        No Flower lifecycle events recorded for this run yet.
      </p>
    );
  } else {
    body = (
      <>
        <div
          className="grid grid-cols-2 md:grid-cols-5 gap-px rounded-sm overflow-hidden border"
          style={{ borderColor: "var(--border-subtle)" }}
        >
          <SummaryStat
            label="Current round"
            value={summary.currentRound === null ? "—" : String(summary.currentRound)}
          />
          <SummaryStat label="Completed rounds" value={String(summary.completedRounds)} />
          <SummaryStat label="Failed rounds" value={String(summary.failedRounds)} />
          <SummaryStat label="Fit workers" value={String(summary.fitWorkers)} />
          <SummaryStat label="Eval workers" value={String(summary.evaluateWorkers)} />
        </div>

        {summary.rounds.length > 0 && (
          <div className="flex flex-col gap-2">
            <div className="flex flex-col gap-0.5">
              <Label className="text-[9px] font-mono uppercase tracking-[0.1em] text-muted-foreground">
                Rounds
              </Label>
              <p className="text-xs text-muted-foreground">
                fit / eval shows completed phases per participating node
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {summary.rounds.map((round) => (
                <RoundChip key={round.round} summary={round} />
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-col gap-1">
          <Label className="text-[9px] font-mono uppercase tracking-[0.1em] text-muted-foreground">
            Recent events
          </Label>
          <ul className="flex flex-col">
            {recent.map((event) => (
              <li
                key={event.taskEventId}
                className="flex flex-wrap items-center gap-x-3 gap-y-0.5 border-b py-1.5 font-mono text-[10px]"
                style={{ borderColor: "var(--border-subtle)" }}
              >
                <span
                  className="tabular-nums"
                  style={{ color: "var(--text-secondary)" }}
                  title={event.timestamp}
                >
                  {TIME_FORMAT.format(new Date(event.timestamp))}
                </span>
                <span className="tabular-nums" style={{ color: "var(--text-secondary)" }}>
                  R{event.serverRound ?? "—"}
                </span>
                <span style={{ color: "var(--text-primary)" }}>
                  {event.type.replace(/^fl\./, "")}
                </span>
                <span style={{ color: "var(--amber-primary)" }}>
                  {flowerNodeLabel(event.nodeId, nodeNameMap)}
                </span>
              </li>
            ))}
          </ul>
          {events.length > recent.length && (
            <p className="font-mono text-[10px]" style={{ color: "var(--text-secondary)" }}>
              Showing the latest {recent.length} of {events.length} events — export
              CSV for the full list.
            </p>
          )}
        </div>
      </>
    );
  }

  return (
    <section className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <Label className="text-[9px] font-mono uppercase tracking-[0.1em] text-muted-foreground">
            Flower events
          </Label>
          <p className="text-xs text-muted-foreground">
            Lifecycle evidence from the ServerApp: rounds, phases and
            participating nodes
          </p>
        </div>
        <Button
          variant="outline"
          size="xs"
          onClick={() =>
            downloadCsv(flowerEventsCsv(events, nodeNameMap))
          }
          disabled={!hasEvents}
        >
          <FileSpreadsheet size={12} /> Export CSV
        </Button>
      </div>
      {body}
    </section>
  );
}
