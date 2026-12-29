import { TaskEvent } from '@platform/proto';
import {
  FlowerEventName,
  FlowerEvents,
  FlowerLifecycleEvent,
} from './constants';

const knownEvents = new Set<string>(Object.values(FlowerEvents));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalPositiveInteger(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    return undefined;
  }
  return value;
}

function parseNodeId(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^[1-9]\d{0,19}$/.test(value)) {
    return undefined;
  }
  const id = BigInt(value);
  return id <= 18446744073709551615n ? value : undefined;
}

function eventPhase(type: FlowerEventName): 'fit' | 'evaluate' | 'round' | 'run' {
  if (type.includes('.fit.')) return 'fit';
  if (type.includes('.evaluate.')) return 'evaluate';
  if (type.startsWith('fl.round.')) return 'round';
  return 'run';
}

export function parseTaskEvent(taskEvent: TaskEvent): FlowerLifecycleEvent {
  if (!knownEvents.has(taskEvent.event)) {
    throw new Error(`Unsupported Flower lifecycle event: ${taskEvent.event}`);
  }

  const timestamp = new Date(taskEvent.timestamp);
  if (Number.isNaN(timestamp.getTime())) {
    throw new Error('Flower task event has an invalid timestamp');
  }

  const data: unknown = JSON.parse(
    taskEvent.data,
    (key: string, value: unknown, context?: { source?: string }): unknown =>
      key === 'node_id' && typeof value === 'number' && context?.source
        ? context.source
        : value,
  );
  if (!isRecord(data) || data.type !== taskEvent.event) {
    throw new Error('Flower task event payload does not match its event type');
  }
  const rawEventId = data.event_id;
  if (typeof rawEventId !== 'string') {
    throw new Error('Flower task event payload has an invalid event_id');
  }
  const eventId = /^[0-9a-f]{32}$/i.test(rawEventId)
    ? rawEventId.replace(
        /^(.{8})(.{4})(.{4})(.{4})(.{12})$/,
        '$1-$2-$3-$4-$5',
      )
    : rawEventId;
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      eventId,
    )
  ) {
    throw new Error('Flower task event payload has an invalid event_id');
  }

  const {
    type: _type,
    event_id: _eventId,
    node_id: nodeId,
    server_round: serverRound,
    ...metadata
  } = data;

  const parsedNodeId = parseNodeId(nodeId);
  const parsedRound = optionalPositiveInteger(serverRound);
  if (taskEvent.event.startsWith('fl.node.') && !parsedNodeId) {
    throw new Error('Flower node event has an invalid node_id');
  }
  if (!taskEvent.event.startsWith('fl.run.') && !parsedRound) {
    throw new Error('Flower lifecycle event has an invalid server_round');
  }

  return {
    id: taskEvent.id,
    eventId,
    timestamp,
    type: taskEvent.event as FlowerEventName,
    phase: eventPhase(taskEvent.event as FlowerEventName),
    ...(parsedNodeId ? { nodeId: parsedNodeId } : {}),
    ...(parsedRound ? { serverRound: parsedRound } : {}),
    metadata,
  };
}
