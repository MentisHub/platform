"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api/client";
import type {
  CreateTraining,
  StartTrainingResponse,
  TrainingRunResponse,
} from "@platform/contracts";

/** One persisted Flower lifecycle event correlated to a training run. */
export interface TrainingEvent {
  taskEventId: string;
  eventId: string;
  type: string;
  phase: string | null;
  nodeId: string | null;
  serverRound: number | null;
  timestamp: string;
}

export type TrainingEventsQuery = {
  limit?: number;
  after?: string;
  nodeId?: string;
  serverRound?: number;
};

export const trainingApi = {
  list: (projectId: string) =>
    api.get<TrainingRunResponse[]>(`/projects/${projectId}/trainings`),

  get: (projectId: string, trainingId: string) =>
    api.get<TrainingRunResponse>(`/projects/${projectId}/trainings/${trainingId}`),

  create: (projectId: string, data: CreateTraining) =>
    api.post<StartTrainingResponse>(`/projects/${projectId}/trainings`, data),

  deploy: (projectId: string, trainingId: string) =>
    api.post<StartTrainingResponse>(
      `/projects/${projectId}/trainings/${trainingId}/deploy`,
    ),

  run: (projectId: string, trainingId: string) =>
    api.post<TrainingRunResponse>(
      `/projects/${projectId}/trainings/${trainingId}/run`,
    ),

  events: (
    projectId: string,
    trainingId: string,
    params?: TrainingEventsQuery,
  ) =>
    api.get<TrainingEvent[]>(
      `/projects/${projectId}/trainings/${trainingId}/events`,
      params,
    ),
};

// ── Paginated event retrieval ──────────────────────────────────────────────────

/** Server cap on `limit` (see TrainingEventsQueryDto). */
const EVENTS_PAGE_SIZE = 200;
/** Hard bound on pages walked per request, so a stuck cursor cannot loop forever. */
const EVENTS_MAX_PAGES = 100;
/** Live runs poll for new lifecycle evidence; finished runs are static. */
const LIVE_REFRESH_MS = 10_000;

/**
 * Reads every event of a run by walking the `after` cursor until the server
 * returns a short page. Bounded by {@link EVENTS_MAX_PAGES} and guarded against
 * a non-advancing cursor.
 */
export async function fetchTrainingEvents(
  projectId: string,
  trainingId: string,
): Promise<TrainingEvent[]> {
  const events: TrainingEvent[] = [];
  let after: string | undefined;

  for (let page = 0; page < EVENTS_MAX_PAGES; page += 1) {
    const batch = await trainingApi.events(projectId, trainingId, {
      limit: EVENTS_PAGE_SIZE,
      after,
    });
    if (!Array.isArray(batch)) throw new Error("Could not load Flower lifecycle events.");
    for (const event of batch) {
      if (!/^[1-9][0-9]{0,19}$/.test(event.taskEventId) ||
          (after !== undefined && BigInt(event.taskEventId) <= BigInt(after)) ||
          !Number.isFinite(Date.parse(event.timestamp)) ||
          (event.serverRound !== null && (!Number.isInteger(event.serverRound) || event.serverRound <= 0))) {
        throw new Error("Could not load Flower lifecycle events.");
      }
      after = event.taskEventId;
      events.push(event);
    }
    if (batch.length < EVENTS_PAGE_SIZE) return events;
  }
  throw new Error("Flower lifecycle event limit exceeded.");
}

/**
 * Flower lifecycle events for one run. Keyed by project + run, so switching
 * runs never serves another run's cache; polling is limited to live runs.
 */
export function useFlowerEvents(
  projectId: string,
  trainingId: string,
  isLive: boolean,
  enabled = true,
) {
  return useQuery({
    queryKey: ["training", "events", projectId, trainingId],
    queryFn: () => fetchTrainingEvents(projectId, trainingId),
    enabled: enabled && !!projectId && !!trainingId,
    refetchInterval: isLive ? LIVE_REFRESH_MS : false,
    staleTime: isLive ? 0 : 30_000,
  });
}

// ── Flower lifecycle view model ────────────────────────────────────────────────

export type FlowerRoundStatus = "completed" | "failed" | "running" | "started";

export interface FlowerRoundSummary {
  round: number;
  status: FlowerRoundStatus;
  /** Nodes that completed the fit phase in this round. */
  fitCompleted: number;
  /** Nodes that emitted any fit event in this round. */
  fitParticipants: number;
  /** Nodes that completed the evaluate phase in this round. */
  evaluateCompleted: number;
  /** Nodes that emitted any evaluate event in this round. */
  evaluateParticipants: number;
}

export interface FlowerRunSummary {
  currentRound: number | null;
  completedRounds: number;
  failedRounds: number;
  /** Nodes that completed at least one fit phase across the run. */
  fitWorkers: number;
  /** Nodes that completed at least one evaluate phase across the run. */
  evaluateWorkers: number;
  rounds: FlowerRoundSummary[];
}

interface RoundAccumulator {
  round: number;
  started: boolean;
  completed: boolean;
  failed: boolean;
  phaseActivity: boolean;
  fitNodes: Set<string>;
  fitCompletedNodes: Set<string>;
  evaluateNodes: Set<string>;
  evaluateCompletedNodes: Set<string>;
}

function addNode(set: Set<string>, nodeId: string | null): void {
  if (nodeId) set.add(nodeId);
}

function roundStatus(acc: RoundAccumulator): FlowerRoundStatus {
  if (acc.failed) return "failed";
  if (acc.completed) return "completed";
  if (acc.phaseActivity || acc.fitNodes.size > 0 || acc.evaluateNodes.size > 0) {
    return "running";
  }
  return "started";
}

/** Folds raw Flower events into per-round lifecycle progress. */
export function summarizeFlowerRun(events: TrainingEvent[]): FlowerRunSummary {
  const rounds = new Map<number, RoundAccumulator>();
  const fitWorkers = new Set<string>();
  const evaluateWorkers = new Set<string>();
  let currentRound: number | null = null;

  for (const event of events) {
    if (event.serverRound === null) continue;

    currentRound =
      currentRound === null
        ? event.serverRound
        : Math.max(currentRound, event.serverRound);

    let acc = rounds.get(event.serverRound);
    if (!acc) {
      acc = {
        round: event.serverRound,
        started: false,
        completed: false,
        failed: false,
        phaseActivity: false,
        fitNodes: new Set(),
        fitCompletedNodes: new Set(),
        evaluateNodes: new Set(),
        evaluateCompletedNodes: new Set(),
      };
      rounds.set(event.serverRound, acc);
    }

    switch (event.type) {
      case "fl.round.started":
        acc.started = true;
        break;
      case "fl.round.completed":
        acc.completed = true;
        break;
      case "fl.round.failed":
        acc.failed = true;
        break;
      case "fl.round.fit.started":
      case "fl.round.fit.completed":
      case "fl.round.fit.failed":
      case "fl.round.evaluate.started":
      case "fl.round.evaluate.completed":
      case "fl.round.evaluate.failed":
        acc.phaseActivity = true;
        break;
      case "fl.node.fit.started":
        addNode(acc.fitNodes, event.nodeId);
        break;
      case "fl.node.fit.completed":
        addNode(acc.fitNodes, event.nodeId);
        addNode(acc.fitCompletedNodes, event.nodeId);
        addNode(fitWorkers, event.nodeId);
        break;
      case "fl.node.fit.failed":
        addNode(acc.fitNodes, event.nodeId);
        break;
      case "fl.node.evaluate.started":
        addNode(acc.evaluateNodes, event.nodeId);
        break;
      case "fl.node.evaluate.completed":
        addNode(acc.evaluateNodes, event.nodeId);
        addNode(acc.evaluateCompletedNodes, event.nodeId);
        addNode(evaluateWorkers, event.nodeId);
        break;
      case "fl.node.evaluate.failed":
        addNode(acc.evaluateNodes, event.nodeId);
        break;
      default:
        break;
    }
  }

  const summaries = Array.from(rounds.values())
    .sort((a, b) => a.round - b.round)
    .map((acc) => ({
      round: acc.round,
      status: roundStatus(acc),
      fitCompleted: acc.fitCompletedNodes.size,
      fitParticipants: acc.fitNodes.size,
      evaluateCompleted: acc.evaluateCompletedNodes.size,
      evaluateParticipants: acc.evaluateNodes.size,
    }));

  return {
    currentRound,
    completedRounds: summaries.filter((r) => r.status === "completed").length,
    failedRounds: summaries.filter((r) => r.status === "failed").length,
    fitWorkers: fitWorkers.size,
    evaluateWorkers: evaluateWorkers.size,
    rounds: summaries,
  };
}

/** Human-readable participant label, falling back to a short Flower node id. */
export function flowerNodeLabel(
  nodeId: string | null,
  nodeNameMap: Map<string, string>,
): string {
  if (!nodeId) return "ServerApp";
  return nodeNameMap.get(nodeId) ?? `node-${nodeId.slice(-6)}`;
}

// ── CSV export ─────────────────────────────────────────────────────────────────

const CSV_HEADERS = [
  "Timestamp",
  "Round",
  "Phase",
  "Event Type",
  "Node",
  "Node ID",
  "Event ID",
  "Task Event ID",
] as const;

function csvEscape(value: string): string {
  const safe = /^[=+@\-\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/**
 * Serializes every fetched event. Numeric fields (round, ids, timestamps) stay
 * raw for downstream analysis; the actor column carries the node label.
 */
export function flowerEventsCsv(
  events: TrainingEvent[],
  nodeNameMap: Map<string, string>,
): string {
  const lines = [CSV_HEADERS.join(",")];

  for (const event of events) {
    const cells = [
      event.timestamp,
      event.serverRound === null ? "" : String(event.serverRound),
      event.phase ?? "",
      event.type,
      flowerNodeLabel(event.nodeId, nodeNameMap),
      event.nodeId ?? "",
      event.eventId,
      event.taskEventId,
    ];
    lines.push(cells.map(csvEscape).join(","));
  }

  return lines.join("\n");
}
