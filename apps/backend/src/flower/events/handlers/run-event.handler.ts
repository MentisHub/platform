import { Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { TrainingService } from '../../../training/services/training.service';
import { FlowerEvents, FlowerRunEventPayload } from '../constants';

@Injectable()
export class RunEventHandler {
  private readonly logger: Logger = new Logger(RunEventHandler.name);

  constructor(
    @Inject(forwardRef(() => TrainingService))
    private readonly trainingService: TrainingService,
  ) {}

  @OnEvent(FlowerEvents.RUN_STARTED)
  async handleRunStarted({
    runId,
    event,
  }: FlowerRunEventPayload): Promise<void> {
    const numRounds = event.metadata['num_rounds'];

    await this.trainingService.update(runId, {
      startedAt: event.timestamp,
    });

    this.logger.log(
      {
        action: 'run.started',
        runId,
        numRounds: typeof numRounds === 'number' ? numRounds : undefined,
        timestamp: event.timestamp,
      },
      'Training run started',
    );
  }

  @OnEvent(FlowerEvents.RUN_COMPLETED)
  async handleRunCompleted({
    runId,
    event,
  }: FlowerRunEventPayload): Promise<void> {
    const result = await this.trainingService.completeRun(
      runId,
      event.timestamp,
    );

    this.logger.log(
      {
        action: 'run.completed',
        runId,
        metrics: result.metrics,
      },
      'Training run completed successfully',
    );
  }

  @OnEvent(FlowerEvents.RUN_FAILED)
  async handleRunFailed({
    runId,
    event,
  }: FlowerRunEventPayload): Promise<void> {
    await this.trainingService.failRun(runId, event.timestamp);

    this.logger.error(
      {
        action: 'run.failed',
        runId,
        error: event.metadata['error'],
      },
      'Training run failed',
    );
  }
}
