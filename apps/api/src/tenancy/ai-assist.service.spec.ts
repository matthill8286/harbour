import { ConfigService } from '@nestjs/config';
import { AiAssistService } from './ai-assist.service';

function make(options: {
  provider?: string;
  flag?: boolean;
  /** What the counting statement returns: a row when a call was taken. */
  counted?: Array<{ quantity: number }>;
  env?: Record<string, string>;
}) {
  const ai = {
    provider: () => options.provider ?? 'anthropic',
    completeJson: jest.fn().mockResolvedValue({ from: 'model' }),
    completeText: jest
      .fn()
      .mockResolvedValue({ text: 'from model', source: 'anthropic' }),
  };
  const prisma = {
    $queryRaw: jest
      .fn()
      .mockResolvedValue(options.counted ?? [{ quantity: 1 }]),
  };
  const features = {
    isEnabled: jest.fn().mockResolvedValue(options.flag ?? true),
  };
  const service = new AiAssistService(
    prisma as never,
    { get: (key: string) => options.env?.[key] } as ConfigService,
    features as never,
    ai as never,
  );
  return { service, ai, prisma, features };
}

const json = {
  system: 's',
  user: 'u',
  schemaHint: '{}',
  logFallback: { from: 'fallback' },
};
const text = { system: 's', user: 'u', logFallback: 'fallback' };

describe('AiAssistService', () => {
  beforeEach(() => jest.spyOn(console, 'warn').mockImplementation());
  afterEach(() => jest.restoreAllMocks());

  it('asks the model and counts the call when the workspace has it on', async () => {
    const { service, ai, prisma, features } = make({});
    await expect(service.completeJson('org1', json)).resolves.toEqual({
      from: 'model',
    });
    await expect(service.completeText('org1', text)).resolves.toEqual({
      text: 'from model',
      source: 'anthropic',
    });
    expect(features.isEnabled).toHaveBeenCalledWith('org1', 'AI_ASSIST');
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(2);
    expect(ai.completeJson).toHaveBeenCalledWith(json);
  });

  it('is off until the workspace turns it on: nothing is sent or counted', async () => {
    const { service, ai, prisma } = make({ flag: false });
    await expect(service.completeJson('org1', json)).resolves.toEqual({
      from: 'fallback',
    });
    await expect(service.completeText('org1', text)).resolves.toEqual({
      text: 'fallback',
      source: 'log',
    });
    expect(ai.completeJson).not.toHaveBeenCalled();
    expect(ai.completeText).not.toHaveBeenCalled();
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('does not read the flag when no provider is configured', async () => {
    const { service, features } = make({ provider: 'log' });
    await expect(service.enabled('org1')).resolves.toBe(false);
    expect(features.isEnabled).not.toHaveBeenCalled();
  });

  it('gives the fallback once the monthly cap is reached', async () => {
    const { service, ai } = make({ counted: [] });
    await expect(service.completeText('org1', text)).resolves.toEqual({
      text: 'fallback',
      source: 'log',
    });
    expect(ai.completeText).not.toHaveBeenCalled();
  });

  it('reads the cap from AI_MONTHLY_CALL_CAP, and ignores a bad value', () => {
    expect(make({}).service.cap()).toBe(500);
    expect(make({ env: { AI_MONTHLY_CALL_CAP: '40' } }).service.cap()).toBe(40);
    expect(make({ env: { AI_MONTHLY_CALL_CAP: 'lots' } }).service.cap()).toBe(
      500,
    );
  });
});
