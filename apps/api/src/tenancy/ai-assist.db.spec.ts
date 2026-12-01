/**
 * The monthly AI cap against a real PostgreSQL database. Skipped unless
 * TEST_DATABASE_URL names a scratch database that already has the schema.
 */
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { AiAssistService } from './ai-assist.service';
import { FeaturesService } from './features.service';

const url = process.env.TEST_DATABASE_URL;
const describeWithDatabase = url ? describe : describe.skip;

describeWithDatabase('the monthly AI cap', () => {
  let prisma: PrismaClient;
  let organisationId: string;
  const completeText = jest.fn(() =>
    Promise.resolve({ text: 'from model', source: 'anthropic' }),
  );
  const ask = { system: 's', user: 'u', logFallback: 'fallback' };

  const service = () =>
    new AiAssistService(
      prisma as never,
      {
        get: (key: string) => (key === 'AI_MONTHLY_CALL_CAP' ? '3' : undefined),
      } as ConfigService,
      new FeaturesService(prisma as never),
      { provider: () => 'anthropic', completeText } as never,
    );

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url } } });
    const slug = `ai-cap-${randomUUID()}`;
    organisationId = (
      await prisma.organisation.create({ data: { name: slug, slug } })
    ).id;
  });

  afterAll(async () => {
    await prisma?.organisation.delete({ where: { id: organisationId } });
    await prisma?.$disconnect();
  });

  it('sends nothing until the workspace turns AI assistance on', async () => {
    await expect(service().completeText(organisationId, ask)).resolves.toEqual({
      text: 'fallback',
      source: 'log',
    });
    await expect(service().status(organisationId)).resolves.toEqual({
      available: true,
      enabled: false,
      used: 0,
      cap: 3,
    });
  });

  it('stops at the cap, even when calls arrive together', async () => {
    await service().setEnabled(organisationId, true);
    const answers = await Promise.all(
      Array.from({ length: 8 }, () =>
        service().completeText(organisationId, ask),
      ),
    );
    expect(
      answers.filter((answer) => answer.source === 'anthropic'),
    ).toHaveLength(3);
    expect(completeText).toHaveBeenCalledTimes(3);
    await expect(service().status(organisationId)).resolves.toMatchObject({
      enabled: true,
      used: 3,
    });
  });

  it('starts again in a new month', async () => {
    await prisma.usageRecord.updateMany({
      where: { organisationId, metric: 'AI_CALLS' },
      data: { periodStart: new Date('2020-01-01T00:00:00Z') },
    });
    await expect(service().completeText(organisationId, ask)).resolves.toEqual({
      text: 'from model',
      source: 'anthropic',
    });
  });
});
