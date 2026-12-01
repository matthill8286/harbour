import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import { AiTransport } from './ai-transport';

describe('AiTransport', () => {
  const make = (env: Record<string, string | undefined>) =>
    new AiTransport({
      get: (key: string, fallback?: string) => env[key] ?? fallback,
    } as ConfigService);

  it('defaults to log', () => {
    expect(make({}).provider()).toBe('log');
  });

  it('uses openai only when a key is present', () => {
    expect(
      make({ AI_PROVIDER: 'openai', OPENAI_API_KEY: 'sk-test' }).provider(),
    ).toBe('openai');
    expect(make({ AI_PROVIDER: 'openai' }).provider()).toBe('log');
  });

  it('returns logFallback for completeText without network', async () => {
    const transport = make({});
    await expect(
      transport.completeText({
        system: 'Draft a note',
        user: 'intent',
        logFallback: 'Hello from template',
      }),
    ).resolves.toEqual({ text: 'Hello from template', source: 'log' });
  });

  it('returns logFallback for completeJson without network', async () => {
    const transport = make({});
    await expect(
      transport.completeJson({
        system: 'Pick one',
        user: 'context',
        schemaHint: '{ "id": string }',
        logFallback: { id: 'central' },
      }),
    ).resolves.toEqual({ id: 'central' });
  });

  describe('with the Anthropic provider', () => {
    const env = { AI_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'sk-ant-test' };
    const answer = (text: string, stop_reason = 'end_turn') => ({
      stop_reason,
      content: [
        { type: 'thinking', thinking: '' },
        { type: 'text', text },
      ],
    });
    /** A transport whose requests go to `create` and never to the network. */
    const withClient = (create: jest.Mock) => {
      class Stubbed extends AiTransport {
        protected anthropicClient() {
          return { beta: { messages: { create } } } as unknown as Anthropic;
        }
      }
      return new Stubbed({
        get: (key: string, fallback?: string) =>
          (env as Record<string, string>)[key] ?? fallback,
      } as ConfigService);
    };
    type Sent = {
      model: string;
      system: string;
      fallbacks: string;
      output_config: { effort: string; format?: unknown };
      messages: Array<{ content: Array<Record<string, unknown>> }>;
    };
    const sent = (create: jest.Mock) =>
      (create.mock.calls as Array<[Sent]>)[0][0];

    afterEach(() => jest.restoreAllMocks());

    it('is used only when a key is present', () => {
      expect(make(env).provider()).toBe('anthropic');
      expect(make({ AI_PROVIDER: 'anthropic' }).provider()).toBe('log');
    });

    it('writes text with the default model and a fallback for a decline', async () => {
      const create = jest
        .fn()
        .mockResolvedValue(answer(' Your car has sailed. '));
      await expect(
        withClient(create).completeText({
          system: 'Draft a note',
          user: 'intent',
          logFallback: 'template',
        }),
      ).resolves.toEqual({ text: 'Your car has sailed.', source: 'anthropic' });
      expect(sent(create)).toMatchObject({
        model: 'claude-opus-5-5',
        system: 'Draft a note',
        fallbacks: 'default',
        output_config: { effort: 'low' },
        messages: [{ content: [{ type: 'text', text: 'intent' }] }],
      });
    });

    it('holds the answer to the schema and reads fenced JSON', async () => {
      const schema = { type: 'object' };
      const create = jest
        .fn()
        .mockResolvedValue(answer('```json\n{"id":"north"}\n```'));
      await expect(
        withClient(create).completeJson({
          system: 'Pick one',
          user: 'context',
          schemaHint: '{ "id": string }',
          schema,
        }),
      ).resolves.toEqual({ id: 'north' });
      expect(sent(create).output_config.format).toEqual({
        type: 'json_schema',
        schema,
      });
    });

    it('sends a PDF as a document and a photo as an image, before the text', async () => {
      const create = jest.fn().mockResolvedValue(answer('{}'));
      await withClient(create).completeJson({
        system: 'Read the V5C',
        user: 'fields',
        schemaHint: '{}',
        attachments: [
          { mediaType: 'application/pdf', data: Buffer.from('pdf') },
          { mediaType: 'image/jpeg', data: Buffer.from('jpg') },
        ],
      });
      expect(sent(create).messages[0].content).toEqual([
        {
          type: 'document',
          source: {
            type: 'base64',
            media_type: 'application/pdf',
            data: Buffer.from('pdf').toString('base64'),
          },
        },
        {
          type: 'image',
          source: {
            type: 'base64',
            media_type: 'image/jpeg',
            data: Buffer.from('jpg').toString('base64'),
          },
        },
        { type: 'text', text: 'fields' },
      ]);
    });

    it('uses the fallback when the model declines', async () => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const create = jest.fn().mockResolvedValue(answer('', 'refusal'));
      const transport = withClient(create);
      await expect(
        transport.completeText({ system: 's', user: 'u', logFallback: 'f' }),
      ).resolves.toEqual({ text: 'f', source: 'anthropic' });
      await expect(
        transport.completeJson({
          system: 's',
          user: 'u',
          schemaHint: '{}',
          logFallback: { id: 'central' },
        }),
      ).resolves.toEqual({ id: 'central' });
    });

    it('answers 503 on a failure and logs only its kind', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const create = jest
        .fn()
        .mockRejectedValue(
          new Anthropic.APIError(
            500,
            { detail: 'about AB12CDE' },
            'about AB12CDE',
            new Headers(),
          ),
        );
      await expect(
        withClient(create).completeText({
          system: 's',
          user: 'u',
          logFallback: 'f',
        }),
      ).rejects.toThrow(ServiceUnavailableException);
      expect(warn.mock.calls).toEqual([['Anthropic failed: HTTP 500']]);
    });
  });
});
