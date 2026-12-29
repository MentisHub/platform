import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  forwardRef,
} from '@nestjs/common';
import { OnEvent, EventEmitter2 } from '@nestjs/event-emitter';
import { TaskEvent } from '@platform/proto';
import { PrismaService } from '../../prisma/prisma.service';
import { TrainingService } from '../../training/services/training.service';
import {
  FLOWER_RUN_WATCH_REQUESTED,
  FlowerRunEventPayload,
  FlowerRunWatchPayload,
} from '../events/constants';
import { parseTaskEvent } from '../events/task-event';
import { FlowerService } from './flower.service';

@Injectable()
export class FlowerEventStreamService implements OnModuleInit, OnModuleDestroy {
  private readonly logger: Logger = new Logger(FlowerEventStreamService.name);
  private readonly watchers = new Map<
    string,
    {
      flowerRunId: string;
      lastTaskEventId?: bigint;
      restartTimeout?: NodeJS.Timeout;
      stream?: { cancel(): void };
      stopped: boolean;
    }
  >();

  constructor(
    private readonly flowerService: FlowerService,
    @Inject(forwardRef(() => TrainingService))
    private readonly trainingService: TrainingService,
    private readonly prisma: PrismaService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async onModuleInit() {
    const activeRuns = await this.trainingService.listActiveFlowerRuns();
    for (const run of activeRuns) {
      this.watchRun({
        runId: run.id,
        flowerRunId: run.flowerRunId,
        afterTaskEventId: run.lastTaskEventId,
      });
    }
  }

  onModuleDestroy() {
    for (const [runId, watcher] of this.watchers) {
      watcher.stopped = true;
      if (watcher.restartTimeout) clearTimeout(watcher.restartTimeout);
      watcher.stream?.cancel();
      this.watchers.delete(runId);
    }
  }

  @OnEvent(FLOWER_RUN_WATCH_REQUESTED)
  watchRun({
    runId,
    flowerRunId,
    afterTaskEventId,
  }: FlowerRunWatchPayload): void {
    if (this.watchers.has(runId)) {
      return;
    }

    this.watchers.set(runId, { flowerRunId, stopped: false });
    this.watchers.get(runId)!.lastTaskEventId = afterTaskEventId ?? undefined;
    this.startStream(runId);
  }

  private startStream(runId: string): void {
    const watcher = this.watchers.get(runId);
    if (!watcher || watcher.stopped) return;

    const stream = this.flowerService.streamRunEvents(
      watcher.flowerRunId,
      watcher.lastTaskEventId?.toString(),
    );
    watcher.stream = stream;
    let processing = Promise.resolve();
    let streamFailed = false;

    stream.on('data', (response: { taskEvent?: TaskEvent }) => {
      if (!response.taskEvent) return;
      processing = processing.then(async () => {
        if (streamFailed) return;
        const acknowledged = await this.processEvent(runId, response.taskEvent!);
        if (!acknowledged) {
          streamFailed = true;
          stream.cancel();
          this.scheduleRestart(runId);
          return;
        }
        watcher.lastTaskEventId = BigInt(response.taskEvent!.id);
      });
    });

    stream.on('error', (error) => {
      this.logger.warn(
        {
          action: 'stream.error',
          runId,
          flowerRunId: watcher.flowerRunId,
          err: error,
        },
        'Flower run event stream interrupted',
      );
      this.scheduleRestart(runId);
    });

    stream.on('end', () => {
      void processing
        .then(async () => {
          if (streamFailed) return;
          const status = await this.flowerService.getRunStatus(watcher.flowerRunId);
          if (status.status !== 'finished') return;
          if (status.subStatus === 'completed') {
            await this.trainingService.completeRun(runId, new Date());
          } else {
            await this.trainingService.failRun(runId, new Date());
          }
        })
        .catch((error) => {
          this.logger.warn(
            { action: 'stream.status_unavailable', runId, err: error },
            'Flower run status could not be confirmed',
          );
        })
        .finally(() => this.scheduleRestart(runId));
    });
  }

  private scheduleRestart(runId: string): void {
    const watcher = this.watchers.get(runId);
    if (!watcher || watcher.stopped) return;

    if (watcher.restartTimeout) clearTimeout(watcher.restartTimeout);

    this.logger.log(
      {
        action: 'stream.restart_scheduled',
        runId,
        flowerRunId: watcher.flowerRunId,
        delayMs: 5000,
      },
      'Scheduling Flower run event stream restart',
    );

    watcher.restartTimeout = setTimeout(() => {
      void this.restart(runId);
    }, 5000);
  }

  private async restart(runId: string): Promise<void> {
    const current = this.watchers.get(runId);
    if (!current || current.stopped) return;
    current.restartTimeout = undefined;

    try {
      const activeRun = (await this.trainingService.listActiveFlowerRuns()).find(
        (run) => run.id === runId,
      );
      if (this.watchers.get(runId) !== current || current.stopped) return;
      this.watchers.delete(runId);
      if (activeRun) {
        this.watchRun({
          runId: activeRun.id,
          flowerRunId: activeRun.flowerRunId,
          afterTaskEventId: activeRun.lastTaskEventId,
        });
      }
    } catch (error) {
      this.logger.warn(
        { action: 'stream.restart_unavailable', runId, err: error },
        'Flower run event stream restart could not be completed',
      );
      this.scheduleRestart(runId);
    }
  }

  private async processEvent(
    runId: string,
    taskEvent: TaskEvent,
  ): Promise<boolean> {
    try {
      const eventId = BigInt(taskEvent.id);
      if (eventId <= 0n) return true;
      await this.prisma.$transaction(async (tx) => {
        const run = await tx.trainingRun.findUnique({
          where: { id: runId },
          select: { lastTaskEventId: true, flowerRunId: true },
        });
        if (
          !run ||
          (run.lastTaskEventId !== null && eventId <= run.lastTaskEventId)
        )
          return;

        if (run.flowerRunId !== taskEvent.runId) {
          this.logger.warn(
            { action: 'event.run_mismatch', runId, taskEventId: taskEvent.id },
            'Flower task event rejected for a different run',
          );
          await tx.trainingRun.update({
            where: { id: runId },
            data: { lastTaskEventId: eventId },
          });
          return;
        }

        let event;
        try {
          event = parseTaskEvent(taskEvent);
        } catch (error) {
          this.logger.warn(
            { action: 'event.parse', runId, eventId: taskEvent.id, error },
            'Invalid Flower task event acknowledged without projection',
          );
        }
        if (event) {
          const existing = await tx.trainingEvent.findUnique({
            where: { runId_eventId: { runId, eventId: event.eventId } },
            select: { id: true },
          });
          if (!existing) {
            await this.eventEmitter.emitAsync(event.type, {
              runId,
              event,
            } satisfies FlowerRunEventPayload);
            await tx.trainingEvent.create({
              data: {
                runId,
                taskEventId: eventId,
                eventId: event.eventId,
                type: event.type,
                phase: event.phase,
                nodeId: event.nodeId,
                serverRound: event.serverRound,
                timestamp: event.timestamp,
              },
            });
          }
        }

        await tx.trainingRun.update({
          where: { id: runId },
          data: { lastTaskEventId: eventId },
        });
      });
      return true;
    } catch (error) {
      this.logger.error(
        {
          action: 'event.process',
          err: error instanceof Error ? error : new Error(String(error)),
          eventType: taskEvent.event,
          runId,
        },
        'Error processing event',
      );
      return false;
    }
  }
}
