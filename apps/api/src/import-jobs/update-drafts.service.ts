import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type UpdateDraftReason } from '@prisma/client';
import { customerStatusLabel, type RouteWorkflow } from '@vip/shared';
import type { AuthUser } from '../auth/auth.types';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../integrations/notifications.service';
import { readNotificationSettings } from '../organisations/notification-settings';
import { PrismaService } from '../prisma/prisma.service';
import { AiAssistService } from '../tenancy/ai-assist.service';
import { WorkflowRoutesService } from '../workflow/workflow-routes.service';
import {
  buildCustomerNoteDraft,
  vehicleSummaryFromParts,
} from './customer-note-draft';

export const UPDATE_SYSTEM =
  'You write short, professional customer updates for Harbour vehicle imports. Use only the facts provided. Never invent costs, margins, prices, IMEI, tracker ids, internal notes, or delivery promises you were not given. Do not mention internal ops tooling. Plain text only — no markdown headings.';

const day = (date: Date) => date.toISOString().slice(0, 10);
const longDate = (date: Date) =>
  date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });

const jobSelect = {
  id: true,
  organisationId: true,
  reference: true,
  status: true,
  routeId: true,
  customerId: true,
  expectedDeliveryDate: true,
  vehicle: {
    select: { make: true, model: true, variant: true, ukRegistration: true },
  },
} satisfies Prisma.ImportJobSelect;
type DraftJob = Prisma.ImportJobGetPayload<{ select: typeof jobSelect }>;

/**
 * Customer updates that Harbour drafts by itself, when a job changes status or
 * is predicted to be late. A draft waits for staff: nothing reaches the
 * customer until someone sends it, unless an Admin chose that the status sends
 * by itself. A draft says only what is on the job.
 */
@Injectable()
export class UpdateDraftsService {
  private readonly logger = new Logger(UpdateDraftsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ai: AiAssistService,
    private readonly workflows: WorkflowRoutesService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Drafts the update for a status a job has just reached. Never throws: the
   * status change has already been saved and must not fail because of this.
   */
  async afterStatusChange(user: AuthUser, jobId: string, to: string) {
    // A cancelled job gets a personal message from staff, not a drafted one.
    if (to === 'CANCELLED') return;
    try {
      const job = await this.job(user.organisationId, jobId);
      if (!job) return;
      const route = await this.workflows.workflowFor(
        user.organisationId,
        job.routeId,
      );
      const label = customerStatusLabel(route, to);
      const draft = await this.create(job, route, {
        reason: 'STATUS_CHANGE',
        dedupeKey: `status:${to}`,
        intent: `Tell the customer their vehicle has reached this point: ${label}`,
        facts: {},
      });
      if (!draft) return;
      const settings = await this.prisma.organisationSettings.findUnique({
        where: { organisationId: user.organisationId },
        select: { notificationSettings: true },
      });
      const { autoSendStatuses } = readNotificationSettings(
        settings?.notificationSettings,
      );
      if (autoSendStatuses.includes(to)) {
        await this.send(user, jobId, draft.id, undefined, true);
      }
    } catch (error) {
      this.logger.warn(
        `Could not draft an update for job ${jobId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /**
   * Drafts the update for a job predicted to miss its expected date. One is
   * drafted for each expected date, so staff are not asked twice about the
   * same delay. It is never sent by itself.
   */
  async forPredictedLate(
    organisationId: string,
    jobId: string,
    predicted: { earliest: Date; latest: Date },
  ) {
    const job = await this.job(organisationId, jobId);
    if (!job?.expectedDeliveryDate) return null;
    const route = await this.workflows.workflowFor(organisationId, job.routeId);
    return this.create(job, route, {
      reason: 'PREDICTED_LATE',
      dedupeKey: `late:${day(job.expectedDeliveryDate)}`,
      intent: `Tell the customer that delivery is now likely between ${longDate(predicted.earliest)} and ${longDate(predicted.latest)}, later than the ${longDate(job.expectedDeliveryDate)} we expected. Apologise for the delay in one sentence`,
      facts: {
        expectedDeliveryDate: day(job.expectedDeliveryDate),
        likelyFrom: day(predicted.earliest),
        likelyTo: day(predicted.latest),
      },
    });
  }

  /** The drafts waiting for staff on one job, newest first. */
  async pending(user: AuthUser, jobId: string) {
    await this.requireJob(user, jobId);
    return this.prisma.customerUpdateDraft.findMany({
      where: {
        organisationId: user.organisationId,
        importJobId: jobId,
        state: 'PENDING',
      },
      select: {
        id: true,
        reason: true,
        body: true,
        source: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /** Jobs with a draft waiting, for the Board, with how many there are in all. */
  async waiting(organisationId: string, take: number, routeId?: string) {
    const where: Prisma.CustomerUpdateDraftWhereInput = {
      organisationId,
      state: 'PENDING',
      ...(routeId ? { importJob: { routeId } } : {}),
    };
    const [shown, total] = await Promise.all([
      this.prisma.customerUpdateDraft.findMany({
        where,
        select: {
          id: true,
          reason: true,
          createdAt: true,
          importJob: { select: { id: true, reference: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        take,
      }),
      this.prisma.customerUpdateDraft.count({ where }),
    ]);
    return { shown, total };
  }

  /**
   * Posts the draft as a note the customer can see, with any wording staff
   * changed, and emails the customer as any customer note does. A draft is
   * sent once: a second send, or a send after a dismissal, is refused.
   */
  async send(
    user: AuthUser,
    jobId: string,
    draftId: string,
    body?: string,
    automatic = false,
  ) {
    const job = await this.requireJob(user, jobId);
    const text = body?.trim();
    const note = await this.prisma.$transaction(async (tx) => {
      const draft = await this.take(tx, user, jobId, draftId, 'SENT');
      return tx.note.create({
        data: {
          organisationId: user.organisationId,
          importJobId: jobId,
          authorId: user.id,
          body: text || draft.body,
          visibility: 'CUSTOMER',
        },
      });
    });
    void this.audit.record(user, {
      action: automatic
        ? 'CUSTOMER_UPDATE_SENT_AUTOMATICALLY'
        : 'CUSTOMER_UPDATE_SENT',
      entityType: 'Note',
      entityId: note.id,
      metadata: { importJobId: jobId, draftId, edited: Boolean(text) },
    });
    this.notifications.notify({
      type: 'CUSTOMER_NOTE',
      organisationId: user.organisationId,
      importJobId: jobId,
      customerId: job.customerId,
      message: note.body,
    });
    return { sent: true, noteId: note.id };
  }

  /** Sets a draft aside. Nothing is sent. */
  async dismiss(user: AuthUser, jobId: string, draftId: string) {
    await this.requireJob(user, jobId);
    await this.prisma.$transaction((tx) =>
      this.take(tx, user, jobId, draftId, 'DISMISSED'),
    );
    void this.audit.record(user, {
      action: 'CUSTOMER_UPDATE_DISMISSED',
      entityType: 'CustomerUpdateDraft',
      entityId: draftId,
      metadata: { importJobId: jobId },
    });
    return { dismissed: true };
  }

  /** Marks a waiting draft as decided, or refuses when it no longer waits. */
  private async take(
    tx: Prisma.TransactionClient,
    user: AuthUser,
    jobId: string,
    draftId: string,
    state: 'SENT' | 'DISMISSED',
  ) {
    const where = {
      id: draftId,
      importJobId: jobId,
      organisationId: user.organisationId,
    };
    const { count } = await tx.customerUpdateDraft.updateMany({
      where: { ...where, state: 'PENDING' },
      data: { state, decidedAt: new Date(), decidedById: user.id },
    });
    const draft = await tx.customerUpdateDraft.findFirst({ where });
    if (!draft) throw new NotFoundException('Draft not found');
    if (count === 0) {
      throw new ConflictException('This draft was already sent or dismissed.');
    }
    return draft;
  }

  /**
   * Writes one draft, from the model when the workspace has AI assistance on
   * and from the template when it does not. Earlier drafts still waiting on
   * the job are set aside, so staff see one update and not a queue of old news.
   */
  private async create(
    job: DraftJob,
    route: RouteWorkflow,
    input: {
      reason: UpdateDraftReason;
      dedupeKey: string;
      intent: string;
      facts: Record<string, string>;
    },
  ) {
    const existing = await this.prisma.customerUpdateDraft.findUnique({
      where: {
        importJobId_dedupeKey: {
          importJobId: job.id,
          dedupeKey: input.dedupeKey,
        },
      },
      select: { id: true },
    });
    if (existing) return null;

    const statusLabel = customerStatusLabel(route, job.status);
    const vehicleSummary = vehicleSummaryFromParts(job.vehicle ?? {});
    const written = await this.ai.completeText(job.organisationId, {
      system: UPDATE_SYSTEM,
      user: JSON.stringify({
        intent: input.intent,
        tone: 'professional',
        reference: job.reference,
        statusLabel,
        vehicleSummary: vehicleSummary || null,
        ...input.facts,
      }),
      logFallback: buildCustomerNoteDraft({
        reference: job.reference,
        statusLabel,
        vehicleSummary,
        intent: input.intent.replace(/^Tell the customer (that )?/, ''),
      }),
    });
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.customerUpdateDraft.updateMany({
          where: {
            importJobId: job.id,
            state: 'PENDING',
            reason: input.reason,
          },
          data: { state: 'DISMISSED', decidedAt: new Date() },
        });
        return tx.customerUpdateDraft.create({
          data: {
            organisationId: job.organisationId,
            importJobId: job.id,
            reason: input.reason,
            dedupeKey: input.dedupeKey,
            body: written.text,
            source: written.source,
          },
        });
      });
    } catch (error) {
      // Two runs drafted the same event at once. The first one stands.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        return null;
      }
      throw error;
    }
  }

  private job(organisationId: string, jobId: string) {
    return this.prisma.importJob.findFirst({
      where: { id: jobId, organisationId },
      select: jobSelect,
    });
  }

  private async requireJob(user: AuthUser, jobId: string) {
    const job = await this.prisma.importJob.findFirst({
      where: { id: jobId, organisationId: user.organisationId },
      select: { customerId: true },
    });
    if (!job) throw new NotFoundException('Import job not found');
    return job;
  }
}
