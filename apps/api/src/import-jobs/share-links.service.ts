import { randomBytes } from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  customerJourney,
  customerProgress,
  customerStatusLabel,
  isTerminalStatus,
} from '@vip/shared';
import type { AuthUser } from '../auth/auth.types';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { TrackingService } from '../tracking/tracking.service';
import { WorkflowRoutesService } from '../workflow/workflow-routes.service';

/** 24 random bytes: 32 characters that cannot be guessed. */
const newToken = () => randomBytes(24).toString('base64url');

/**
 * Public tracking links. Staff make one for a job, and anyone with it can
 * follow the job with no account. The page shows the vehicle's make and model,
 * the status and journey as the customer sees them, and a coarse map. It never
 * shows the customer, the registration, the VIN, costs, notes, documents,
 * photos or the tracker.
 */
@Injectable()
export class ShareLinksService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly tracking: TrackingService,
    private readonly workflows: WorkflowRoutesService,
    private readonly audit: AuditService,
  ) {}

  /** The job's live link, or null. */
  async get(user: AuthUser, jobId: string) {
    await this.requireJob(user, jobId);
    const link = await this.prisma.jobShareLink.findFirst({
      where: {
        importJobId: jobId,
        organisationId: user.organisationId,
        revokedAt: null,
      },
    });
    return { link: link ? this.view(link) : null };
  }

  /** Makes the job's link, or gives back the live one. A turned-off link comes back with a new token. */
  async create(user: AuthUser, jobId: string) {
    await this.requireJob(user, jobId);
    const existing = await this.prisma.jobShareLink.findUnique({
      where: { importJobId: jobId },
    });
    if (existing && !existing.revokedAt) return { link: this.view(existing) };
    const data = {
      token: newToken(),
      revokedAt: null,
      allowIndexing: false,
      createdById: user.id,
      createdAt: new Date(),
    };
    const link = await this.prisma.jobShareLink.upsert({
      where: { importJobId: jobId },
      update: data,
      create: {
        ...data,
        importJobId: jobId,
        organisationId: user.organisationId,
      },
    });
    void this.audit.record(user, {
      action: 'SHARE_LINK_CREATED',
      entityType: 'ImportJob',
      entityId: jobId,
      metadata: { importJobId: jobId },
    });
    return { link: this.view(link) };
  }

  /** Lets search engines list the page, or asks them not to. */
  async setIndexing(user: AuthUser, jobId: string, allowIndexing: boolean) {
    const link = await this.requireLink(user, jobId);
    const updated = await this.prisma.jobShareLink.update({
      where: { id: link.id },
      data: { allowIndexing },
    });
    return { link: this.view(updated) };
  }

  /** Turns the link off. The address stops working at once. */
  async revoke(user: AuthUser, jobId: string) {
    const link = await this.requireLink(user, jobId);
    await this.prisma.jobShareLink.update({
      where: { id: link.id },
      data: { revokedAt: new Date() },
    });
    void this.audit.record(user, {
      action: 'SHARE_LINK_REVOKED',
      entityType: 'ImportJob',
      entityId: jobId,
      metadata: { importJobId: jobId },
    });
    return { link: null };
  }

  /** What the public page shows, or a 404 for an unknown or turned-off link. */
  async publicView(token: string) {
    const link = /^[A-Za-z0-9_-]{20,64}$/.test(token)
      ? await this.prisma.jobShareLink.findUnique({
          where: { token },
          include: {
            importJob: {
              select: {
                id: true,
                status: true,
                routeId: true,
                vehicle: { select: { make: true, model: true } },
              },
            },
            organisation: {
              select: {
                status: true,
                name: true,
                settings: { select: { brandName: true } },
                subscription: { select: { status: true } },
              },
            },
          },
        })
      : null;
    if (!link || link.revokedAt || link.organisation.status !== 'ACTIVE') {
      throw new NotFoundException('This tracking link is not active.');
    }
    const job = link.importJob;
    const route = await this.workflows.workflowFor(
      link.organisationId,
      job.routeId,
    );
    const closed = isTerminalStatus(job.status);
    return {
      brandName:
        link.organisation.settings?.brandName?.trim() || link.organisation.name,
      vehicle: job.vehicle,
      statusLabel: customerStatusLabel(route, job.status),
      progress: customerProgress(route, job.status),
      journey: customerJourney(route, job.status),
      routeLabel: route.shortLabel,
      closed,
      // A finished job shows no map: the vehicle is with its owner.
      tracking: closed
        ? null
        : await this.tracking.forPublic(link.organisationId, job.id),
      allowIndexing: link.allowIndexing,
      // Trial workspaces carry a small line about Harbour, as agreed on 1 December 2026.
      trackedWithHarbour: link.organisation.subscription?.status === 'TRIAL',
    };
  }

  private view(link: {
    token: string;
    allowIndexing: boolean;
    createdAt: Date;
  }) {
    const origin = this.config
      .get<string>('WEB_ORIGIN', 'http://localhost:5173')
      .replace(/\/$/, '');
    return {
      url: `${origin}/track/${link.token}`,
      allowIndexing: link.allowIndexing,
      createdAt: link.createdAt,
    };
  }

  private async requireJob(user: AuthUser, jobId: string) {
    const job = await this.prisma.importJob.findFirst({
      where: { id: jobId, organisationId: user.organisationId },
      select: { id: true },
    });
    if (!job) throw new NotFoundException('Import job not found');
  }

  private async requireLink(user: AuthUser, jobId: string) {
    await this.requireJob(user, jobId);
    const link = await this.prisma.jobShareLink.findFirst({
      where: {
        importJobId: jobId,
        organisationId: user.organisationId,
        revokedAt: null,
      },
    });
    if (!link) throw new NotFoundException('This job has no public link.');
    return link;
  }
}
