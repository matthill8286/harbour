/**
 * Public tracking links against PostgreSQL, through HTTP. Skipped unless
 * TEST_DATABASE_URL names a scratch database that already has the schema.
 */
import { randomUUID } from 'node:crypto';
import {
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { AuthUser } from '../auth/auth.types';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { AuditService } from '../audit/audit.service';
import { MapsService } from '../integrations/maps.service';
import { PrismaService } from '../prisma/prisma.service';
import { RateLimiter } from '../rate-limit/rate-limiter';
import { TrackingService } from '../tracking/tracking.service';
import { WorkflowRoutesService } from '../workflow/workflow-routes.service';
import {
  PublicTrackingController,
  ShareLinksController,
} from './share-links.controller';
import { ShareLinksService } from './share-links.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithDatabase = url ? describe : describe.skip;

describeWithDatabase('public tracking links against PostgreSQL', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let workflows: WorkflowRoutesService;
  const users = new Map<string, AuthUser>();

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    prisma = new PrismaService();
    await prisma.$connect();
    const env: Record<string, string> = { WEB_ORIGIN: 'https://harbour.test' };
    const config = {
      get: (key: string, fallback?: string) => env[key] ?? fallback,
    };
    const signIn: CanActivate = {
      canActivate: (context: ExecutionContext) => {
        const req = context.switchToHttp().getRequest<{
          headers: Record<string, string>;
          user?: AuthUser;
        }>();
        req.user = users.get(req.headers['x-test-user']);
        return Boolean(req.user);
      },
    };
    const module = await Test.createTestingModule({
      controllers: [ShareLinksController, PublicTrackingController],
      providers: [
        ShareLinksService,
        WorkflowRoutesService,
        AuditService,
        RateLimiter,
        { provide: PrismaService, useValue: prisma },
        { provide: ConfigService, useValue: config },
        {
          provide: TrackingService,
          useValue: {
            forPublic: jest.fn().mockResolvedValue({
              map: {},
              current: {
                latitude: 41.7,
                longitude: 26.33,
                recordedAt: '2026-12-01T09:00:00.000Z',
              },
              trail: [],
              plannedRoute: [],
              live: true,
            }),
          },
        },
        { provide: MapsService, useValue: { getConfig: () => ({}) } },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signIn)
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true }));
    await app.listen(0, '127.0.0.1');
    workflows = module.get(WorkflowRoutesService);
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  /** A workspace on the given plan status, with a staff member and a job for a named customer. */
  async function workspace(status: 'ACTIVE' | 'TRIAL' = 'ACTIVE') {
    const id = randomUUID();
    await prisma.organisation.create({
      data: { id, name: `Imports ${id}`, slug: id },
    });
    await prisma.subscription.create({
      data: { organisationId: id, plan: 'DESK', status },
    });
    const staff = await prisma.user.create({
      data: { email: `s-${id}@example.test`, name: 'S' },
    });
    users.set(staff.id, {
      id: staff.id,
      organisationId: id,
      role: 'STAFF',
    } as AuthUser);
    const customer = await prisma.customer.create({
      data: {
        organisationId: id,
        firstName: 'Jane',
        lastName: 'Owner',
        email: `jane-${id}@example.test`,
      },
    });
    const vehicle = await prisma.vehicle.create({
      data: {
        organisationId: id,
        make: 'BMW',
        model: 'M5',
        ukRegistration: 'KN19 XPL',
        vin: 'WBSJF0C50KB123456',
      },
    });
    const route = await workflows.ensureDefault(id);
    const job = await prisma.importJob.create({
      data: {
        organisationId: id,
        reference: 'CY-1',
        customerId: customer.id,
        vehicleId: vehicle.id,
        routeId: route.id,
        status: 'IN_TRANSIT_TO_GREECE',
      },
    });
    await prisma.cost.create({
      data: {
        organisationId: id,
        importJobId: job.id,
        category: 'TRANSPORT',
        description: 'Secret haulier',
        amount: 999,
      },
    });
    await prisma.note.create({
      data: {
        organisationId: id,
        importJobId: job.id,
        authorId: staff.id,
        body: 'Internal margin note',
        visibility: 'INTERNAL',
      },
    });
    return { id, staff: staff.id, jobId: job.id };
  }

  const call = (
    user: string | null,
    method: 'get' | 'post' | 'patch' | 'delete',
    path: string,
  ) => {
    const pending = request(
      app.getHttpServer() as Parameters<typeof request>[0],
    )[method](path);
    return user ? pending.set('x-test-user', user) : pending;
  };
  /** The token from a response that carries a link. */
  const tokenOf = (res: { body: unknown }) =>
    (res.body as { link: { url: string } }).link.url.split('/track/')[1];

  it('makes one link per job, shows the journey and nothing private, and turns off at once', async () => {
    const a = await workspace();
    const path = `/import-jobs/${a.jobId}/share-link`;
    await call(a.staff, 'get', path).expect(200, { link: null });
    const made = await call(a.staff, 'post', path).expect(200);
    expect(made.body.link.url).toMatch(
      /^https:\/\/harbour\.test\/track\/[A-Za-z0-9_-]{32}$/,
    );
    // Asking again gives the same live link.
    expect((await call(a.staff, 'post', path).expect(200)).body.link.url).toBe(
      made.body.link.url,
    );

    const token = tokenOf(made);
    const page = await call(null, 'get', `/public/track/${token}`).expect(200);
    expect(page.headers['x-robots-tag']).toBe('noindex');
    expect(page.headers['cache-control']).toBe('no-store');
    expect(page.body).toMatchObject({
      brandName: `Imports ${a.id}`,
      vehicle: { make: 'BMW', model: 'M5' },
      statusLabel: expect.any(String),
      closed: false,
      trackedWithHarbour: false,
      tracking: { live: true },
    });
    expect(page.body.journey.length).toBeGreaterThan(0);
    const shown = JSON.stringify(page.body);
    for (const secret of [
      'Jane',
      'Owner',
      'KN19',
      'WBSJF0C50',
      'Secret haulier',
      '999',
      'Internal margin',
      'CY-1',
      a.jobId,
    ]) {
      expect(shown).not.toContain(secret);
    }

    // Letting search engines list it drops the header.
    await call(a.staff, 'patch', path)
      .send({ allowIndexing: true })
      .expect(200);
    const listed = await call(null, 'get', `/public/track/${token}`).expect(
      200,
    );
    expect(listed.headers['x-robots-tag']).toBeUndefined();

    await call(a.staff, 'delete', path).expect(200, { link: null });
    await call(null, 'get', `/public/track/${token}`).expect(404);
    // Made again, it has a new address, and the old one stays dead.
    const again = await call(a.staff, 'post', path).expect(200);
    expect(tokenOf(again)).not.toBe(token);
    await call(null, 'get', `/public/track/${token}`).expect(404);
    await call(null, 'get', `/public/track/${tokenOf(again)}`).expect(200);
  });

  it('shows the Harbour line for a workspace on trial, and no map once the job is done', async () => {
    const t = await workspace('TRIAL');
    const made = await call(
      t.staff,
      'post',
      `/import-jobs/${t.jobId}/share-link`,
    ).expect(200);
    const token = tokenOf(made);
    expect(
      (await call(null, 'get', `/public/track/${token}`).expect(200)).body
        .trackedWithHarbour,
    ).toBe(true);
    await prisma.importJob.update({
      where: { id: t.jobId },
      data: { status: 'COMPLETED' },
    });
    expect(
      (await call(null, 'get', `/public/track/${token}`).expect(200)).body,
    ).toMatchObject({ closed: true, tracking: null });
  });

  it("refuses unknown links and keeps one workspace away from another's", async () => {
    const [a, b] = [await workspace(), await workspace()];
    await call(
      null,
      'get',
      '/public/track/not-a-real-token-at-all-0000',
    ).expect(404);
    await call(null, 'get', '/public/track/short').expect(404);
    for (const method of ['get', 'post', 'patch', 'delete'] as const) {
      const res = call(b.staff, method, `/import-jobs/${a.jobId}/share-link`);
      await (
        method === 'patch' ? res.send({ allowIndexing: true }) : res
      ).expect(404);
    }
    await call(null, 'post', `/import-jobs/${a.jobId}/share-link`).expect(403);
    expect(
      await prisma.jobShareLink.count({ where: { organisationId: a.id } }),
    ).toBe(0);
  });

  it('stops answering a suspended workspace', async () => {
    const a = await workspace();
    const made = await call(
      a.staff,
      'post',
      `/import-jobs/${a.jobId}/share-link`,
    ).expect(200);
    await prisma.organisation.update({
      where: { id: a.id },
      data: { status: 'SUSPENDED' },
    });
    await call(null, 'get', `/public/track/${tokenOf(made)}`).expect(404);
  });
});
