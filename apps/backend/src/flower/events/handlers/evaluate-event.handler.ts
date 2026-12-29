import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { NodeStatus, Prisma } from '@prisma/client';
import { NodesService } from 'src/nodes/services/nodes.service';
import { RoundParticipantService } from '../../../training/services/round-participant.service';
import { RoundService } from '../../../training/services/round.service';
import { FlowerEvents, FlowerRunEventPayload } from '../constants';

@Injectable()
export class EvaluateEventHandler {
  private readonly logger: Logger = new Logger(EvaluateEventHandler.name);

  constructor(
    private readonly nodeService: NodesService,
    private readonly roundService: RoundService,
    private readonly roundParticipantService: RoundParticipantService,
  ) {}

  private async resolveRound(runId: string, serverRound?: number) {
    if (serverRound) {
      return this.roundService.findByNumber(runId, serverRound);
    }
    return this.roundService.getLatestRound(runId);
  }

  @OnEvent(FlowerEvents.NODE_EVALUATE_STARTED)
  async handleNodeEvaluateStarted({
    runId,
    event,
  }: FlowerRunEventPayload): Promise<void> {
    if (!event.nodeId) return;
    const node = await this.nodeService.findByFlowerNodeId(event.nodeId);
    if (!node) {
      return;
    }

    const round = await this.resolveRound(runId, event.serverRound);
    if (!round) {
      this.logger.warn(
        {
          action: 'node.evaluate_started',
          runId,
          nodeId: node.id,
          flowerNodeId: event.nodeId,
          issue: 'round_not_found',
        },
        'No round found for node evaluate started event',
      );
      return;
    }

    await this.roundParticipantService.upsert({
      roundId: round.id,
      nodeId: node.id,
      startedAt: event.timestamp,
      metrics: {},
    });
  }

  @OnEvent(FlowerEvents.NODE_EVALUATE_COMPLETED)
  async handleNodeEvaluateCompleted({
    runId,
    event,
  }: FlowerRunEventPayload): Promise<void> {
    if (!event.nodeId) return;
    const node = await this.nodeService.findByFlowerNodeId(event.nodeId);
    if (!node) {
      return;
    }

    const round = await this.resolveRound(runId, event.serverRound);
    if (!round) {
      this.logger.warn(
        {
          action: 'node.evaluate_completed',
          runId,
          nodeId: node.id,
          flowerNodeId: event.nodeId,
          issue: 'round_not_found',
        },
        'No round found for node evaluate completed event',
      );
      return;
    }

    await Promise.all([
      this.roundParticipantService.upsert({
        roundId: round.id,
        nodeId: node.id,
        completedAt: event.timestamp,
        metrics: event.metadata as Prisma.InputJsonValue,
      }),
      this.nodeService.update(node.id, { status: NodeStatus.READY }),
    ]);
  }

  @OnEvent(FlowerEvents.NODE_EVALUATE_FAILED)
  async handleNodeEvaluateFailed({
    runId,
    event,
  }: FlowerRunEventPayload): Promise<void> {
    if (!event.nodeId) return;
    const node = await this.nodeService.findByFlowerNodeId(event.nodeId);
    if (!node) {
      return;
    }

    const round = await this.resolveRound(runId, event.serverRound);
    if (!round) {
      this.logger.warn(
        {
          action: 'node.evaluate_failed',
          runId,
          nodeId: node.id,
          flowerNodeId: event.nodeId,
          issue: 'round_not_found',
        },
        'No round found for node evaluate failed event',
      );
      return;
    }

    await Promise.all([
      this.roundParticipantService.upsert({
        roundId: round.id,
        nodeId: node.id,
        completedAt: event.timestamp,
        failureReason:
          typeof event.metadata['error'] === 'string'
            ? event.metadata['error']
            : undefined,
        metrics: event.metadata as Prisma.InputJsonValue,
      }),
      this.nodeService.update(node.id, { status: NodeStatus.READY }),
    ]);

    this.logger.warn(
      {
        action: 'node.evaluate_failed',
        runId,
        roundId: round.id,
        roundNumber: round.number,
        nodeId: node.id,
        flowerNodeId: event.nodeId,
        failureReason: event.metadata['error'],
      },
      'Node failed evaluate phase',
    );
  }
}
