/**
 * Customer updates that Harbour drafts by itself, against PostgreSQL, with the
 * model and the email faked. Skipped unless TEST_DATABASE_URL names a scratch
 * database that already has the schema.
 */
import { randomUUID } from 'node:crypto';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { WorkflowRoutesService } from '../workflow/workflow-routes.service';
import { UpdateDraftsService } from './update-drafts.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithDatabase = url ? describe : describe.skip;

type Asked = {
  organisationId: string;
  input: { user: string; logFallback: string };
};

describeWithDatabase('drafted customer updates', () => {
  let prisma: PrismaClient;
  let workflows: WorkflowRoutesService;
  const asked: Asked[] = [];
  const notify = jest.fn();
  /** Stands in for the gate: the model answers, unless told AI assistance is off. */
  let assistOn = true;
  const ai = {
    completeText: jest.fn((organisationId: string, input: Asked['input']) => {
      asked.push({ organisationId, input });
      return Promise.resolve(
        assistOn
          ? { text: 'Written by the model.', source: 'anthropic' }
          : { text: input.logFallback, source: 'log' },
      );
    }),
  };
  let service: UpdateDraftsService;

  beforeAll(() => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    const audit = new AuditService(prisma as PrismaService);
    workflows = new WorkflowRoutesService(prisma as PrismaService, audit);
    service = new UpdateDraftsService(
      prisma as PrismaService,
      ai as never,
      workflows,
      { notify } as never,
      audit,
    );
  });
  afterAll(() => prisma?.$disconnect());
  beforeEach(() => {
    asked.length = 0;
    notify.mockClear();
    assistOn = true;
  });

  async function workspace() {
    const id = randomUUID();
    await prisma.organisation.create({ data: { id, name: id, slug: id } });
    const route = await workflows.ensureDefault(id);
    const staff = await prisma.user.create({
      data: { email: `s-${id}@example.test`, name: 'Staff' },
    });
    const customer = await prisma.customer.create({
      data: { organisationId: id, firstName: 'A', lastName: 'B' },
    });
    const vehicle = await prisma.vehicle.create({
      data: {
        organisationId: id,
        make: 'BMW',
        model: '320d',
        ukRegistration: 'KN19 XPL',
        vin: 'WBA8E9C50KK416532',
      },
    });
    const job = await prisma.importJob.create({
      data: {
        organisationId: id,
        reference: 'CY-9',
        customerId: customer.id,
        vehicleId: vehicle.id,
        routeId: route.id,
        status: 'SHIPPING_TO_CYPRUS',
        expectedDeliveryDate: new Date('2026-12-05T00:00:00Z'),
      },
    });
    await prisma.cost.create({
      data: {
        organisationId: id,
        importJobId: job.id,
        category: 'TRANSPORT',
        description: 'A secret supplier',
        amount: 1234.56,
      },
    });
    const user = {
      id: staff.id,
      organisationId: id,
      role: 'STAFF',
    } as AuthUser;
    return { id, user, jobId: job.id, customerId: customer.id };
  }
  const drafts = (jobId: string) =>
    prisma.customerUpdateDraft.findMany({
      where: { importJobId: jobId },
      orderBy: { createdAt: 'asc' },
    });
  const customerNotes = (jobId: string) =>
    prisma.note.findMany({
      where: { importJobId: jobId, visibility: 'CUSTOMER' },
    });

  it('drafts an update for a late job from facts on the job, and sends nothing', async () => {
    const a = await workspace();
    const predicted = {
      earliest: new Date('2026-12-10T00:00:00Z'),
      latest: new Date('2026-12-14T00:00:00Z'),
    };
    await service.forPredictedLate(a.id, a.jobId, predicted);

    expect(await drafts(a.jobId)).toMatchObject([
      {
        reason: 'PREDICTED_LATE',
        state: 'PENDING',
        body: 'Written by the model.',
        source: 'anthropic',
        dedupeKey: 'late:2026-12-05',
      },
    ]);
    expect(await customerNotes(a.jobId)).toEqual([]);
    expect(notify).not.toHaveBeenCalled();

    // What the model was given: the dates, the reference, the stage and the vehicle.
    const sent = JSON.parse(asked[0].input.user) as Record<string, unknown>;
    expect(asked[0].organisationId).toBe(a.id);
    expect(Object.keys(sent).sort()).toEqual([
      'expectedDeliveryDate',
      'intent',
      'likelyFrom',
      'likelyTo',
      'reference',
      'statusLabel',
      'tone',
      'vehicleSummary',
    ]);
    expect(sent).toMatchObject({
      expectedDeliveryDate: '2026-12-05',
      likelyFrom: '2026-12-10',
      likelyTo: '2026-12-14',
      reference: 'CY-9',
      vehicleSummary: 'BMW 320d (KN19 XPL)',
    });
    // A hidden stage is named as the customer sees it, and no cost or VIN is sent.
    expect(asked[0].input.user).not.toMatch(/secret|1234|WBA8E9C50/i);

    // The same delay is not drafted twice.
    await service.forPredictedLate(a.id, a.jobId, predicted);
    expect(await drafts(a.jobId)).toHaveLength(1);
    expect(asked).toHaveLength(1);
  });

  it('writes the draft from the template when AI assistance is off', async () => {
    const a = await workspace();
    assistOn = false;
    await service.afterStatusChange(a.user, a.jobId, 'ARRIVED_CYPRUS');
    const [draft] = await drafts(a.jobId);
    expect(draft).toMatchObject({ reason: 'STATUS_CHANGE', source: 'log' });
    expect(draft.body).toContain('CY-9');
    expect(draft.body).toContain('Arrived in Cyprus');
  });

  it('waits for staff: sent once with their wording, and then refused', async () => {
    const a = await workspace();
    await service.afterStatusChange(a.user, a.jobId, 'ARRIVED_CYPRUS');
    const [draft] = await service.pending(a.user, a.jobId);
    expect(await customerNotes(a.jobId)).toEqual([]);

    await expect(
      service.send(a.user, a.jobId, draft.id, '  Your car has landed.  '),
    ).resolves.toMatchObject({ sent: true });
    expect(await customerNotes(a.jobId)).toMatchObject([
      { body: 'Your car has landed.', authorId: a.user.id },
    ]);
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'CUSTOMER_NOTE',
        customerId: a.customerId,
        message: 'Your car has landed.',
      }),
    );
    await expect(service.send(a.user, a.jobId, draft.id)).rejects.toThrow(
      ConflictException,
    );
    await expect(service.dismiss(a.user, a.jobId, draft.id)).rejects.toThrow(
      ConflictException,
    );
    expect(await customerNotes(a.jobId)).toHaveLength(1);
    expect(await service.pending(a.user, a.jobId)).toEqual([]);
  });

  it('sends a draft once even when two people press Send together', async () => {
    const a = await workspace();
    await service.afterStatusChange(a.user, a.jobId, 'ARRIVED_CYPRUS');
    const [draft] = await service.pending(a.user, a.jobId);
    const results = await Promise.allSettled([
      service.send(a.user, a.jobId, draft.id),
      service.send(a.user, a.jobId, draft.id),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);
    expect(await customerNotes(a.jobId)).toHaveLength(1);
  });

  it('dismisses a draft without sending, and replaces an older one that still waits', async () => {
    const a = await workspace();
    await service.afterStatusChange(a.user, a.jobId, 'ARRIVED_CYPRUS');
    await service.afterStatusChange(
      a.user,
      a.jobId,
      'READY_FOR_CUSTOMER_COLLECTION',
    );
    expect((await drafts(a.jobId)).map((draft) => draft.state)).toEqual([
      'DISMISSED',
      'PENDING',
    ]);
    const [draft] = await service.pending(a.user, a.jobId);
    await service.dismiss(a.user, a.jobId, draft.id);
    expect(await customerNotes(a.jobId)).toEqual([]);
    expect(notify).not.toHaveBeenCalled();
    // A cancelled job gets no drafted update.
    await service.afterStatusChange(a.user, a.jobId, 'CANCELLED');
    expect(await drafts(a.jobId)).toHaveLength(2);
  });

  it('sends by itself only for a status an Admin chose', async () => {
    const a = await workspace();
    await service.afterStatusChange(a.user, a.jobId, 'ARRIVED_CYPRUS');
    expect(await customerNotes(a.jobId)).toEqual([]);

    await prisma.organisationSettings.upsert({
      where: { organisationId: a.id },
      update: {},
      create: {
        organisationId: a.id,
        notificationSettings: {
          autoSendStatuses: ['READY_FOR_CUSTOMER_COLLECTION'],
        },
      },
    });
    await service.afterStatusChange(
      a.user,
      a.jobId,
      'READY_FOR_CUSTOMER_COLLECTION',
    );
    expect(await customerNotes(a.jobId)).toMatchObject([
      { body: 'Written by the model.', authorId: a.user.id },
    ]);
    // The audit entry is written in the background, so it is waited for.
    const audited = () =>
      prisma.auditLog.count({
        where: {
          organisationId: a.id,
          action: 'CUSTOMER_UPDATE_SENT_AUTOMATICALLY',
        },
      });
    for (let tries = 0; tries < 50 && (await audited()) === 0; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(await audited()).toBe(1);
  });

  it("keeps one workspace away from another's drafts", async () => {
    const [a, b] = [await workspace(), await workspace()];
    await service.afterStatusChange(a.user, a.jobId, 'ARRIVED_CYPRUS');
    const [draft] = await service.pending(a.user, a.jobId);
    await expect(service.pending(b.user, a.jobId)).rejects.toThrow(
      NotFoundException,
    );
    for (const jobId of [a.jobId, b.jobId]) {
      await expect(service.send(b.user, jobId, draft.id)).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.dismiss(b.user, jobId, draft.id)).rejects.toThrow(
        NotFoundException,
      );
    }
    expect(await customerNotes(a.jobId)).toEqual([]);
    expect((await service.waiting(a.id, 8)).total).toBe(1);
    expect((await service.waiting(b.id, 8)).total).toBe(0);
  });
});
