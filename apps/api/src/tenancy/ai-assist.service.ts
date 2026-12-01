import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AiTransport,
  type AiProvider,
  type CompleteJsonInput,
  type CompleteTextInput,
} from '../integrations/ai-transport';
import { PrismaService } from '../prisma/prisma.service';
import { FeaturesService } from './features.service';
import { monthStartUtc } from './tenant-keys';

/** AI calls a workspace may make in one UTC month, unless AI_MONTHLY_CALL_CAP says otherwise. */
export const DEFAULT_AI_MONTHLY_CALL_CAP = 500;

/**
 * The only way a feature reaches the model for a workspace. It asks the model
 * when an Admin has turned AI assistance on and the workspace is under its
 * monthly cap, and counts each call. Otherwise the caller gets its own
 * fallback, exactly as it does when no provider is configured, so every
 * feature keeps working without the model.
 */
@Injectable()
export class AiAssistService {
  private readonly logger = new Logger(AiAssistService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly features: FeaturesService,
    private readonly ai: AiTransport,
  ) {}

  cap(): number {
    const configured = Number(this.config.get<string>('AI_MONTHLY_CALL_CAP'));
    return Number.isInteger(configured) && configured >= 0
      ? configured
      : DEFAULT_AI_MONTHLY_CALL_CAP;
  }

  /** The configured provider. `log` means no model is reachable at all. */
  provider(): AiProvider {
    return this.ai.provider();
  }

  /** Whether a provider is configured and this workspace has turned it on. */
  async enabled(organisationId: string): Promise<boolean> {
    return (
      this.ai.provider() !== 'log' &&
      (await this.features.isEnabled(organisationId, 'AI_ASSIST'))
    );
  }

  /** What the Workspace page shows: the switch, and this month's calls against the cap. */
  async status(organisationId: string, at = new Date()) {
    const [enabled, record] = await Promise.all([
      this.features.isEnabled(organisationId, 'AI_ASSIST'),
      this.prisma.usageRecord.findUnique({
        where: {
          organisationId_metric_periodStart: {
            organisationId,
            metric: 'AI_CALLS',
            periodStart: monthStartUtc(at),
          },
        },
        select: { quantity: true },
      }),
    ]);
    return {
      /** False when the server has no model provider, so the switch does nothing. */
      available: this.ai.provider() !== 'log',
      enabled,
      used: record?.quantity ?? 0,
      cap: this.cap(),
    };
  }

  async setEnabled(organisationId: string, enabled: boolean) {
    await this.prisma.organisationFeature.upsert({
      where: { organisationId_flag: { organisationId, flag: 'AI_ASSIST' } },
      update: { enabled },
      create: { organisationId, flag: 'AI_ASSIST', enabled },
    });
  }

  async completeJson<T = Record<string, unknown>>(
    organisationId: string,
    input: CompleteJsonInput<T>,
  ): Promise<T> {
    if (await this.claim(organisationId)) return this.ai.completeJson(input);
    return input.logFallback ?? ({} as T);
  }

  async completeText(
    organisationId: string,
    input: CompleteTextInput,
  ): Promise<{ text: string; source: AiProvider }> {
    if (await this.claim(organisationId)) return this.ai.completeText(input);
    return { text: input.logFallback, source: 'log' };
  }

  /**
   * Takes one call from this month's allowance. The count and the check are one
   * statement, so two calls at once cannot both take the last place.
   */
  private async claim(organisationId: string, at = new Date()) {
    if (!(await this.enabled(organisationId))) return false;
    const periodStart = monthStartUtc(at);
    const cap = this.cap();
    const counted = await this.prisma.$queryRaw<Array<{ quantity: number }>>`
      INSERT INTO "UsageRecord" ("id", "organisationId", "metric", "periodStart", "quantity")
      SELECT
        'usage_ai_' || gen_random_uuid()::text,
        ${organisationId},
        'AI_CALLS'::"UsageMetric",
        ${periodStart},
        1
      WHERE ${cap} >= 1
      ON CONFLICT ("organisationId", "metric", "periodStart")
      DO UPDATE SET "quantity" = "UsageRecord"."quantity" + 1
      WHERE "UsageRecord"."quantity" < ${cap}
      RETURNING "quantity"
    `;
    if (counted.length === 0) {
      this.logger.warn(`ai monthly cap reached for ${organisationId}`);
      return false;
    }
    return true;
  }
}
