export const FlowerEvents = {
  // Run lifecycle
  RUN_STARTED: 'fl.run.started',
  RUN_COMPLETED: 'fl.run.completed',
  RUN_FAILED: 'fl.run.failed',

  // Round lifecycle
  ROUND_STARTED: 'fl.round.started',
  ROUND_FIT_STARTED: 'fl.round.fit.started',
  ROUND_FIT_COMPLETED: 'fl.round.fit.completed',
  ROUND_FIT_FAILED: 'fl.round.fit.failed',
  ROUND_EVALUATE_STARTED: 'fl.round.evaluate.started',
  ROUND_EVALUATE_COMPLETED: 'fl.round.evaluate.completed',
  ROUND_EVALUATE_FAILED: 'fl.round.evaluate.failed',
  ROUND_COMPLETED: 'fl.round.completed',
  ROUND_FAILED: 'fl.round.failed',

  // Node training
  NODE_FIT_STARTED: 'fl.node.fit.started',
  NODE_FIT_COMPLETED: 'fl.node.fit.completed',
  NODE_FIT_FAILED: 'fl.node.fit.failed',
  NODE_EVALUATE_STARTED: 'fl.node.evaluate.started',
  NODE_EVALUATE_COMPLETED: 'fl.node.evaluate.completed',
  NODE_EVALUATE_FAILED: 'fl.node.evaluate.failed',
} as const;

export type FlowerEventName = (typeof FlowerEvents)[keyof typeof FlowerEvents];

export interface FlowerLifecycleEvent {
  id: string;
  eventId: string;
  timestamp: Date;
  type: FlowerEventName;
  phase: 'fit' | 'evaluate' | 'round' | 'run';
  nodeId?: string;
  serverRound?: number;
  metadata: Record<string, unknown>;
}

export interface FlowerRunEventPayload {
  runId: string;
  event: FlowerLifecycleEvent;
}

export interface FlowerRunWatchPayload {
  runId: string;
  flowerRunId: string;
  afterTaskEventId?: bigint | null;
}

export const FLOWER_RUN_WATCH_REQUESTED = 'flower.run.watch_requested';
