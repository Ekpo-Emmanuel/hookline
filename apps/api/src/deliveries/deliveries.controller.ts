import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { ManagementGuard } from '../management.guard.js';
import { exactTimeField, limitField, timeField } from '../pagination.js';
import { parseInput, uuid } from '../validation.js';
import { WorkspaceId } from '../workspace.js';
import { DeliveriesService } from './deliveries.service.js';
import { filterFields, statusField } from './delivery-filter.js';
import { DEFAULT_BULK_LIMIT, MAX_BULK_LIMIT, ReplayService } from './replay.service.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_STATS_WINDOW_MS = 7 * DAY_MS;

// Strict, so that a misspelled filter is refused instead of matching everything.
const listQuery = z
  .strictObject({
    ...filterFields,
    status: statusField,
    sort: z.enum(['created', 'died']).default('created'),
    limit: limitField,
    cursor: z.string().max(500).optional(),
  })
  .superRefine((query, context) => {
    const needsDead =
      query.sort === 'died' || query.deadFrom !== undefined || query.deadTo !== undefined;
    if (needsDead && query.status !== 'dead') {
      context.addIssue({
        code: 'custom',
        path: ['status'],
        message: 'must be dead to filter or sort by the time of death',
      });
    }
  });

const detailQuery = z.strictObject({
  attemptsLimit: limitField,
  attemptsBefore: z.coerce.number().int().min(1).max(2_147_483_647).optional(),
});

const statsQuery = z.strictObject({
  from: timeField.optional(),
  to: timeField.optional(),
  destinationId: uuid.optional(),
});

const replayOne = z.strictObject({
  expectedAttemptCount: z.number().int().min(0).max(2_147_483_647).optional(),
});

const replayMany = z.strictObject({
  // At least one condition, so that "replay everything" cannot happen by omission.
  filter: z
    .strictObject(filterFields)
    .refine(
      (filter) => Object.values(filter).some((value) => value !== undefined),
      'needs at least one condition',
    ),
  limit: z.number().int().min(1).max(MAX_BULK_LIMIT).default(DEFAULT_BULK_LIMIT),
  deadBefore: exactTimeField.optional(),
  dryRun: z.boolean().default(false),
});

@Controller('deliveries')
@UseGuards(ManagementGuard)
export class DeliveriesController {
  constructor(
    private readonly deliveriesService: DeliveriesService,
    private readonly replayService: ReplayService,
  ) {}

  @Post('replay')
  @HttpCode(200)
  replayMany(@WorkspaceId() workspaceId: string, @Body() body: unknown) {
    return this.replayService.replayMany(workspaceId, parseInput(replayMany, body));
  }

  @Post(':id/replay')
  @HttpCode(200)
  replayOne(@WorkspaceId() workspaceId: string, @Param('id') id: string, @Body() body: unknown) {
    // The body is optional.
    const { expectedAttemptCount } = parseInput(replayOne, body ?? {});
    return this.replayService.replayOne(workspaceId, parseInput(uuid, id), expectedAttemptCount);
  }

  /** `?status=dead` is the dead-letter queue. */
  @Get()
  list(@WorkspaceId() workspaceId: string, @Query() query: unknown) {
    const { sort, ...rest } = parseInput(listQuery, query);
    return this.deliveriesService.list(workspaceId, { ...rest, order: sort });
  }

  // Declared before ':id', which would otherwise match it.
  @Get('stats')
  stats(@WorkspaceId() workspaceId: string, @Query() query: unknown) {
    const input = parseInput(statsQuery, query);
    const to = input.to === undefined ? new Date() : new Date(input.to);
    const from = input.from === undefined ? new Date(to.getTime() - DAY_MS) : new Date(input.from);
    const window = to.getTime() - from.getTime();
    if (window <= 0 || window > MAX_STATS_WINDOW_MS) {
      throw new BadRequestException(['from: the window must be positive and at most 7 days']);
    }
    return this.deliveriesService.stats(workspaceId, {
      from,
      to,
      destinationId: input.destinationId,
    });
  }

  @Get(':id')
  get(@WorkspaceId() workspaceId: string, @Param('id') id: string, @Query() query: unknown) {
    const { attemptsLimit, attemptsBefore } = parseInput(detailQuery, query);
    return this.deliveriesService.get(workspaceId, parseInput(uuid, id), {
      limit: attemptsLimit,
      before: attemptsBefore,
    });
  }
}
