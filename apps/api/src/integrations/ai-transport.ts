import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import { OutboundStatusError, outboundCall } from './outbound-call';

/** A written answer can take a while. */
export const OPENAI_TIMEOUT_MS = 30_000;

/** Reading a document takes longer than a short draft. */
export const ANTHROPIC_TIMEOUT_MS = 60_000;

const UNAVAILABLE =
  'The writing assistant is not answering. Please try again shortly.';

export type AiProvider = 'log' | 'openai' | 'anthropic';

/** A file the model reads with the request. Only the Anthropic provider reads them. */
export type AiAttachment = {
  mediaType:
    'application/pdf' | 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
  data: Buffer;
};

export type CompleteJsonInput<T = unknown> = {
  system: string;
  user: string;
  schemaHint: string;
  /**
   * A JSON Schema for the answer. With it the Anthropic provider can only
   * return JSON of that shape. Every object needs `required` and
   * `additionalProperties: false`.
   */
  schema?: Record<string, unknown>;
  /** Documents or images to read, such as an uploaded V5C. */
  attachments?: AiAttachment[];
  /** Returned when provider is log (no network). */
  logFallback?: T;
};

export type CompleteTextInput = {
  system: string;
  user: string;
  /** Returned when provider is log (no network). */
  logFallback: string;
};

/**
 * Shared AI adapter (mirrors EmailTransport).
 * Env: AI_PROVIDER=log|openai|anthropic.
 * OpenAI: OPENAI_API_KEY, optional OPENAI_MODEL (gpt-4o-mini).
 * Anthropic: ANTHROPIC_API_KEY, optional ANTHROPIC_MODEL (claude-opus-5-5).
 */
@Injectable()
export class AiTransport {
  private readonly logger = new Logger(AiTransport.name);

  constructor(private readonly config: ConfigService) {}

  provider(): AiProvider {
    const configured = this.config
      .get<string>('AI_PROVIDER', 'log')
      .trim()
      .toLowerCase();
    if (configured === 'openai' && this.openaiKey()) {
      return 'openai';
    }
    if (configured === 'anthropic' && this.anthropicKey()) {
      return 'anthropic';
    }
    return 'log';
  }

  async completeJson<T = Record<string, unknown>>(
    input: CompleteJsonInput<T>,
  ): Promise<T> {
    const source = this.provider();
    if (source === 'log') {
      this.logger.log(
        `ai[log] json system=${JSON.stringify(input.system.slice(0, 80))}`,
      );
      if (input.logFallback !== undefined) {
        return input.logFallback;
      }
      return {} as T;
    }
    const system = `${input.system}\n\nRespond with JSON only matching: ${input.schemaHint}`;
    const content =
      source === 'anthropic'
        ? await this.claudeMessage({
            system,
            user: input.user,
            schema: input.schema,
            attachments: input.attachments,
          })
        : await this.chatCompletion({ system, user: input.user, json: true });
    try {
      return JSON.parse(unfenced(content)) as T;
    } catch {
      this.logger.warn(`ai[${source}] returned non-JSON`);
      if (input.logFallback !== undefined) {
        return input.logFallback;
      }
      throw new Error('The model returned non-JSON');
    }
  }

  async completeText(
    input: CompleteTextInput,
  ): Promise<{ text: string; source: AiProvider }> {
    const source = this.provider();
    if (source === 'log') {
      this.logger.log(
        `ai[log] text system=${JSON.stringify(input.system.slice(0, 80))}`,
      );
      return { text: input.logFallback, source };
    }
    const text =
      source === 'anthropic'
        ? await this.claudeMessage({ system: input.system, user: input.user })
        : await this.chatCompletion({
            system: input.system,
            user: input.user,
            json: false,
          });
    return { text: text.trim() || input.logFallback, source };
  }

  private anthropicKey() {
    return this.config.get<string>('ANTHROPIC_API_KEY')?.trim() || '';
  }

  private anthropicModel() {
    return (
      this.config.get<string>('ANTHROPIC_MODEL')?.trim() || 'claude-opus-5-5'
    );
  }

  private anthropic?: Anthropic;

  /** Separate so a test can stand in for the network. */
  protected anthropicClient(): Anthropic {
    this.anthropic ??= new Anthropic({
      apiKey: this.anthropicKey(),
      timeout: ANTHROPIC_TIMEOUT_MS,
      maxRetries: 1,
    });
    return this.anthropic;
  }

  /**
   * One request to Claude. An empty string means the model declined, and the
   * caller then uses its own fallback. A failure becomes a 503, and only its
   * kind is logged: the request can hold a registration or a customer's name.
   */
  private async claudeMessage(args: {
    system: string;
    user: string;
    schema?: Record<string, unknown>;
    attachments?: AiAttachment[];
  }): Promise<string> {
    const files = (args.attachments ?? []).map(
      (file): Anthropic.Beta.BetaContentBlockParam =>
        file.mediaType === 'application/pdf'
          ? {
              type: 'document',
              source: {
                type: 'base64',
                media_type: file.mediaType,
                data: file.data.toString('base64'),
              },
            }
          : {
              type: 'image',
              source: {
                type: 'base64',
                media_type: file.mediaType,
                data: file.data.toString('base64'),
              },
            },
    );
    try {
      const response = await this.anthropicClient().beta.messages.create({
        model: this.anthropicModel(),
        max_tokens: 16000,
        // A model that declines is retried on its default fallback model.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        // These are short drafts and extractions, so the least thinking does.
        output_config: {
          effort: 'low',
          ...(args.schema
            ? { format: { type: 'json_schema', schema: args.schema } }
            : {}),
        },
        system: args.system,
        messages: [
          {
            role: 'user',
            content: [...files, { type: 'text', text: args.user }],
          },
        ],
      });
      if (response.stop_reason === 'refusal') {
        this.logger.warn('Anthropic declined the request');
        return '';
      }
      return response.content
        .flatMap((block) => (block.type === 'text' ? [block.text] : []))
        .join('')
        .trim();
    } catch (error) {
      this.logger.warn(`Anthropic failed: ${anthropicFailureKind(error)}`);
      throw new ServiceUnavailableException(UNAVAILABLE);
    }
  }

  private openaiKey() {
    return this.config.get<string>('OPENAI_API_KEY')?.trim() || '';
  }

  private model() {
    return (
      this.config.get<string>('OPENAI_MODEL', 'gpt-4o-mini')?.trim() ||
      'gpt-4o-mini'
    );
  }

  private async chatCompletion(args: {
    system: string;
    user: string;
    json: boolean;
  }) {
    return outboundCall(this.logger, {
      service: 'OpenAI',
      url: 'https://api.openai.com/v1/chat/completions',
      timeoutMs: OPENAI_TIMEOUT_MS,
      unavailable: UNAVAILABLE,
      init: {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.openaiKey()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: this.model(),
          temperature: 0.4,
          ...(args.json ? { response_format: { type: 'json_object' } } : {}),
          messages: [
            { role: 'system', content: args.system },
            { role: 'user', content: args.user },
          ],
        }),
      },
      read: async (response) => {
        if (!response.ok) throw new OutboundStatusError(response.status);
        const payload = (await response.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        return payload.choices?.[0]?.message?.content?.trim() ?? '';
      },
    });
  }
}

/** A model sometimes wraps JSON in a code fence. */
function unfenced(content: string): string {
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(content.trim());
  return fenced ? fenced[1] : content;
}

function anthropicFailureKind(error: unknown): string {
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return 'no answer in time';
  }
  if (error instanceof Anthropic.APIConnectionError) return 'no connection';
  if (error instanceof Anthropic.APIError && error.status) {
    return `HTTP ${error.status}`;
  }
  return error instanceof Error ? error.name : 'error';
}

/** Alias used by parallel Harbour AI slices — keep in sync with AiTransport. */
export { AiTransport as AITransport };
