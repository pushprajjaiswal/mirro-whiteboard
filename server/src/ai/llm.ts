import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config.js';

let client: Anthropic | null = null;

/**
 * One Claude call that must return JSON matching `schema` (structured outputs).
 * Server-side refusal fallbacks are enabled, so a policy decline is retried on a
 * fallback model inside the same call instead of failing the job.
 */
export async function llmJson<T>(system: string, user: string, schema: Record<string, unknown>): Promise<T> {
  client ??= new Anthropic({ timeout: 120_000, maxRetries: 2 });
  const params = {
    model: config.anthropicModel,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'medium', format: { type: 'json_schema', schema } },
    system,
    messages: [{ role: 'user', content: user }],
  };
  const resp = await client.beta.messages.create(params as unknown as Anthropic.Beta.Messages.MessageCreateParamsNonStreaming);
  if (resp.stop_reason === 'refusal') throw new Error('the model declined this request');
  if (resp.stop_reason === 'max_tokens') throw new Error('the model response was cut off');
  const text = resp.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  return JSON.parse(text) as T;
}

export const aiAvailable = () => config.aiEnabled;
