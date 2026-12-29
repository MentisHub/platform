jest.mock('../../prisma/prisma.service', () => ({
  PrismaService: class PrismaServiceMock {},
}));
jest.mock('../../training/services/training.service', () => ({
  TrainingService: class TrainingServiceMock {},
}));


import { EventEmitter } from 'node:events';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '../../prisma/prisma.service';
import { TrainingService } from '../../training/services/training.service';
import { FlowerService } from './flower.service';
import { FlowerEventStreamService } from './event-stream.service';

const runId = '589c47b7-3dfd-48b0-ac76-f60533cd9564';
const flowerRunId = '123456789';
const eventId = 'a89e8089-139f-4f25-a832-4c64e1a9cb50';
const eventTimestamp = '2026-09-27T02:15:30.000Z';

function makeTaskEvent(run: string) {
  return {
    id: '342',
    timestamp: eventTimestamp,
    runId: run,
    taskId: '991',
    event: 'fl.node.fit.started',
    data: JSON.stringify({
      type: 'fl.node.fit.started',
      event_id: eventId,
      node_id: '8222120050257475570',
      server_round: 1,
    }),
  };
}

function makeService() {
  const stream = Object.assign(new EventEmitter(), { cancel: jest.fn() });
  const trainingRunUpdate = jest.fn().mockResolvedValue({});
  const trainingEventCreate = jest.fn().mockResolvedValue({});
  const trainingEventFindUnique = jest.fn().mockResolvedValue(null);
  const transaction = {
    trainingRun: {
      findUnique: jest.fn().mockResolvedValue({
        lastTaskEventId: null,
        flowerRunId,
      }),
      update: trainingRunUpdate,
    },
    trainingEvent: {
      findUnique: trainingEventFindUnique,
      create: trainingEventCreate,
    },
  };
  const prisma = {
    $transaction: jest.fn((callback) => callback(transaction)),
  } as unknown as PrismaService;
  const flower = {
    streamRunEvents: jest.fn(() => stream),
    getRunStatus: jest.fn(),
  } as unknown as FlowerService;
  const training = {
    completeRun: jest.fn(),
    failRun: jest.fn(),
    listActiveFlowerRuns: jest.fn(),
  } as unknown as TrainingService;
  const eventEmitter = {
    emitAsync: jest.fn().mockResolvedValue(true),
  } as unknown as EventEmitter2;
  const service = new FlowerEventStreamService(
    flower,
    training,
    prisma,
    eventEmitter,
  );

  return {
    eventEmitter,
    flower,
    training,
    service,
    stream,
    trainingEventCreate,
    trainingEventFindUnique,
    trainingRunUpdate,
  };
}

async function drainEventProcessing(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe('FlowerEventStreamService', () => {
  it('persists a valid event only after matching the observed Flower run', async () => {
    const state = makeService();
    state.service.watchRun({ runId, flowerRunId });

    state.stream.emit('data', { taskEvent: makeTaskEvent(flowerRunId) });
    await drainEventProcessing();

    expect(state.trainingEventCreate).toHaveBeenCalledWith({
      data: {
        runId,
        taskEventId: 342n,
        eventId,
        type: 'fl.node.fit.started',
        phase: 'fit',
        nodeId: '8222120050257475570',
        serverRound: 1,
        timestamp: new Date(eventTimestamp),
      },
    });
    expect(state.trainingRunUpdate).toHaveBeenCalledWith({
      where: { id: runId },
      data: { lastTaskEventId: 342n },
    });
    state.service.onModuleDestroy();
  });

  it('rejects a TaskEvent from a different Flower run without projecting it', async () => {
    const state = makeService();
    state.service.watchRun({ runId, flowerRunId });

    state.stream.emit('data', { taskEvent: makeTaskEvent('987654321') });
    await drainEventProcessing();

    expect(state.trainingEventCreate).not.toHaveBeenCalled();
    expect(state.eventEmitter.emitAsync).not.toHaveBeenCalled();
    expect(state.trainingRunUpdate).toHaveBeenCalledWith({
      where: { id: runId },
      data: { lastTaskEventId: 342n },
    });
    state.service.onModuleDestroy();
  });
  it('retains supervision across database recovery and projects the terminal failure', async () => {
    jest.useFakeTimers();
    const state = makeService();
    const recoveredStream = Object.assign(new EventEmitter(), {
      cancel: jest.fn(),
    });
    const listActiveRuns = jest.mocked(state.training.listActiveFlowerRuns);
    listActiveRuns
      .mockRejectedValueOnce(new Error('database system is in recovery mode'))
      .mockResolvedValueOnce([{ id: runId, flowerRunId, lastTaskEventId: 342n }])
      .mockResolvedValueOnce([]);
    jest.mocked(state.flower.streamRunEvents)
      .mockReturnValueOnce(state.stream as never)
      .mockReturnValue(recoveredStream as never);
    jest.mocked(state.flower.getRunStatus).mockResolvedValue({
      status: 'finished',
      subStatus: 'failed',
    });

    try {
      state.service.watchRun({ runId, flowerRunId });
      state.stream.emit('error', new Error('connection interrupted'));
      await jest.advanceTimersByTimeAsync(5000);
      expect(listActiveRuns).toHaveBeenCalledTimes(1);
      expect(jest.getTimerCount()).toBe(1);

      await jest.advanceTimersByTimeAsync(5000);
      recoveredStream.emit('end');
      await jest.advanceTimersByTimeAsync(0);
      expect(state.training.failRun).toHaveBeenCalledWith(runId, expect.any(Date));
      expect(state.training.completeRun).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(5000);
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      state.service.onModuleDestroy();
      jest.useRealTimers();
    }
  });
});
