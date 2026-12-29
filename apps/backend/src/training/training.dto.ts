import {
  createTrainingSchema,
  linkNodeToTrainingResponse,
  linkNodeToTrainingSchema,
  runTrainingSchema,
  startTrainingResponseSchema,
  trainingRunResponseSchema,
} from '@platform/contracts';
import type { TrainingRun } from '@prisma/client';
import { createZodDto } from 'nestjs-zod';

import { z } from 'zod';

const flowerId = z.string().regex(/^[1-9]\d{0,19}$/).refine(
  (value) => BigInt(value) <= 18446744073709551615n,
);
export const trainingEventsQuerySchema = z.object({
  nodeId: flowerId.optional(),
  serverRound: z.coerce.number().int().positive().optional(),
  after: z.string().regex(/^[1-9]\d{0,18}$/).refine(
    (value) => BigInt(value) <= 9223372036854775807n,
  ).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

export class TrainingEventsQueryDto extends createZodDto(trainingEventsQuerySchema) {}

export class CreateTrainingDto extends createZodDto(createTrainingSchema) {}

export class RunTrainingDto extends createZodDto(runTrainingSchema) {}

export class StartTrainingResponseDto extends createZodDto(
  startTrainingResponseSchema,
) {
  static fromEntity(entity: TrainingRun): StartTrainingResponseDto {
    return startTrainingResponseSchema.parse({
      trainingRunId: entity.id,
      status: entity.status,
    });
  }
}

export class TrainingRunResponseDto extends createZodDto(
  trainingRunResponseSchema,
) {
  static fromEntity(entity: TrainingRun): TrainingRunResponseDto {
    return trainingRunResponseSchema.parse({
      id: entity.id,
      status: entity.status,
      projectId: entity.projectId,
      configuration: (entity.configuration as Record<string, unknown>) ?? null,
      createdAt: entity.createdAt.toISOString(),
      startedAt: entity.startedAt?.toISOString() ?? null,
      completedAt: entity.completedAt?.toISOString() ?? null,
    });
  }
}

export class LinkNodeToTrainingDto extends createZodDto(
  linkNodeToTrainingSchema,
) {}

export class LinkNodeToTrainingResponse extends createZodDto(
  linkNodeToTrainingResponse,
) {}
