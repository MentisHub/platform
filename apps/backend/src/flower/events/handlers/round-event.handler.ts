import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { Prisma, RoundStatus } from '@prisma/client';
import { RoundService } from '../../../training/services/round.service';
import { FlowerEvents, FlowerRunEventPayload } from '../constants';

@Injectable()
export class RoundEventHandler {
  private readonly logger: Logger = new Logger(RoundEventHandler.name);

  constructor(private readonly roundService: RoundService) {}

  private async resolveRound(runId: string, serverRound?: number) {
    if (serverRound) {
      return this.roundService.findByNumber(runId, serverRound);
    }
    return this.roundService.getLatestRound(runId);
  }

  @OnEvent(FlowerEvents.ROUND_STARTED)
  async handleRoundStarted({
    runId,
    event,
  }: FlowerRunEventPayload): Promise<void> {
    const roundNumber = event.serverRound;
    if (!roundNumber) {
      this.logger.warn(
        {
          action: 'round.started',
          runId,
          issue: 'missing_round_metadata',
        },
        'Round started event missing round metadata',
      );
      return;
    }

    await this.roundService.upsertRound({
      runId,
      number: roundNumber,
      status: RoundStatus.STARTED,
      startedAt: event.timestamp,
    });

    this.logger.log(
      {
        action: 'round.started',
        runId,
        roundNumber,
        timestamp: event.timestamp,
      },
      'Round started',
    );
  }

  @OnEvent(FlowerEvents.ROUND_FIT_STARTED)
  async handleRoundFitStarted({
    runId,
    event,
  }: FlowerRunEventPayload): Promise<void> {
    const round = await this.resolveRound(runId, event.serverRound);
    if (!round) {
      this.logger.warn(
        {
          action: 'round.fit_started',
          runId,
          issue: 'round_not_found',
        },
        'No round found for fit started event',
      );
      return;
    }

    if (round.status !== RoundStatus.STARTED) return;

    await this.roundService.updateRound(round.id, {
      status: RoundStatus.FITTING,
    });
  }

  @OnEvent(FlowerEvents.ROUND_FIT_COMPLETED)
  async handleRoundFitCompleted({
    runId,
    event,
  }: FlowerRunEventPayload): Promise<void> {
    const round = await this.resolveRound(runId, event.serverRound);
    if (!round) {
      this.logger.warn(
        {
          action: 'round.fit_completed',
          runId,
          issue: 'round_not_found',
        },
        'No round found for fit completed event',
      );
      return;
    }

    if (round.status !== RoundStatus.FITTING) return;

    const numResults = Number(event.metadata['num_results'] ?? 0);
    const numFailures = Number(event.metadata['num_failures'] ?? 0);

    await this.roundService.updateRound(round.id, {
      status: RoundStatus.AGGREGATING,
      totalParticipants: numResults + numFailures,
      successfulParticipants: numResults,
    });

    this.logger.debug(
      {
        action: 'round.fit_completed',
        runId,
        roundId: round.id,
        roundNumber: round.number,
        numResults,
        numFailures,
        totalParticipants: numResults + numFailures,
      },
      'Round fit phase completed',
    );
  }

  @OnEvent(FlowerEvents.ROUND_FIT_FAILED)
  async handleRoundFitFailed({
    runId,
    event,
  }: FlowerRunEventPayload): Promise<void> {
    const round = await this.resolveRound(runId, event.serverRound);
    if (!round) {
      this.logger.warn(
        {
          action: 'round.fit_failed',
          runId,
          issue: 'round_not_found',
        },
        'No round found for fit failed event',
      );
      return;
    }

    if (
      round.status !== RoundStatus.STARTED &&
      round.status !== RoundStatus.FITTING
    )
      return;

    await this.roundService.updateRound(round.id, {
      status: RoundStatus.FIT_FAILED,
      metrics: event.metadata as Prisma.InputJsonValue,
    });

    this.logger.error(
      {
        action: 'round.fit_failed',
        runId,
        roundId: round.id,
        roundNumber: round.number,
        error: event.metadata['error'],
      },
      'Round fit phase failed',
    );
  }

  @OnEvent(FlowerEvents.ROUND_EVALUATE_STARTED)
  async handleRoundEvaluateStarted({
    runId,
    event,
  }: FlowerRunEventPayload): Promise<void> {
    const round = await this.resolveRound(runId, event.serverRound);
    if (!round) {
      this.logger.warn(
        {
          action: 'round.evaluate_started',
          runId,
          issue: 'round_not_found',
        },
        'No round found for evaluate started event',
      );
      return;
    }

    if (round.status !== RoundStatus.AGGREGATING) return;

    await this.roundService.updateRound(round.id, {
      status: RoundStatus.EVALUATING,
    });
  }

  @OnEvent(FlowerEvents.ROUND_EVALUATE_COMPLETED)
  async handleRoundEvaluateCompleted({
    runId,
    event,
  }: FlowerRunEventPayload): Promise<void> {
    const round = await this.resolveRound(runId, event.serverRound);
    if (!round) {
      this.logger.warn(
        {
          action: 'round.evaluate_completed',
          runId,
          issue: 'round_not_found',
        },
        'No round found for evaluate completed event',
      );
      return;
    }

    if (round.status !== RoundStatus.EVALUATING) return;

    await this.roundService.updateRound(round.id, {
      status: RoundStatus.EVALUATE_AGGREGATING,
      metrics: event.metadata as Prisma.InputJsonValue,
    });

    this.logger.debug(
      {
        action: 'round.evaluate_completed',
        runId,
        roundId: round.id,
        roundNumber: round.number,
        metrics: event.metadata,
      },
      'Round evaluate phase completed',
    );
  }

  @OnEvent(FlowerEvents.ROUND_EVALUATE_FAILED)
  async handleRoundEvaluateFailed({
    runId,
    event,
  }: FlowerRunEventPayload): Promise<void> {
    const round = await this.resolveRound(runId, event.serverRound);
    if (!round) {
      this.logger.warn(
        {
          action: 'round.evaluate_failed',
          runId,
          issue: 'round_not_found',
        },
        'No round found for evaluate failed event',
      );
      return;
    }

    if (round.status !== RoundStatus.EVALUATING) return;

    await this.roundService.updateRound(round.id, {
      status: RoundStatus.EVALUATE_FAILED,
    });

    this.logger.error(
      {
        action: 'round.evaluate_failed',
        runId,
        roundId: round.id,
        roundNumber: round.number,
        error: event.metadata['error'],
      },
      'Round evaluate phase failed',
    );
  }

  @OnEvent(FlowerEvents.ROUND_COMPLETED)
  async handleRoundCompleted({
    runId,
    event,
  }: FlowerRunEventPayload): Promise<void> {
    const round = await this.resolveRound(runId, event.serverRound);
    if (!round) {
      this.logger.warn(
        {
          action: 'round.completed',
          runId,
          issue: 'round_not_found',
        },
        'No round found for round completed event',
      );
      return;
    }

    if (
      round.status === RoundStatus.COMPLETED ||
      round.status === RoundStatus.FAILED
    )
      return;

    await this.roundService.updateRound(round.id, {
      status: RoundStatus.COMPLETED,
      completedAt: event.timestamp,
    });

    this.logger.log(
      {
        action: 'round.completed',
        runId,
        roundId: round.id,
        roundNumber: round.number,
      },
      'Round completed',
    );
  }

  @OnEvent(FlowerEvents.ROUND_FAILED)
  async handleRoundFailed({
    runId,
    event,
  }: FlowerRunEventPayload): Promise<void> {
    const round = await this.resolveRound(runId, event.serverRound);
    if (!round) {
      this.logger.warn(
        {
          action: 'round.failed',
          runId,
          issue: 'round_not_found',
        },
        'No round found for round failed event',
      );
      return;
    }

    if (
      round.status === RoundStatus.COMPLETED ||
      round.status === RoundStatus.FAILED
    )
      return;

    await this.roundService.updateRound(round.id, {
      status: RoundStatus.FAILED,
      completedAt: event.timestamp,
    });

    this.logger.error(
      {
        action: 'round.failed',
        runId,
        roundId: round.id,
        roundNumber: round.number,
        error: event.metadata['error'],
      },
      'Round failed',
    );
  }
}
