import { config } from '../config.js';

const GEMINI_API = 'https://generativelanguage.googleapis.com/v1beta/models';

/**
 * Gemini's structured-output schema is a restricted subset of JSON Schema: no
 * `type` arrays (use `nullable` instead) and no `additionalProperties`. Our
 * schemas in tasks.ts are written as plain JSON Schema (shared in spirit with
 * the earlier Claude-based implementation), so convert them on the way out.
 */
function toGeminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toGeminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const s = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  if (Array.isArray(s.type)) {
    const types = s.type as string[];
    out.type = types.find((t) => t !== 'null') ?? 'string';
    if (types.includes('null')) out.nullable = true;
  } else if (s.type) {
    out.type = s.type;
  }
  if (s.enum) out.enum = s.enum;
  if (s.properties) {
    out.properties = Object.fromEntries(
      Object.entries(s.properties as Record<string, unknown>).map(([k, v]) => [k, toGeminiSchema(v)]),
    );
  }
  if (s.items) out.items = toGeminiSchema(s.items);
  if (s.required) out.required = s.required;
  // `additionalProperties` has no Gemini equivalent; dropping it is harmless since
  // every caller already sanitises the parsed result (unknown ids filtered, etc.).
  return out;
}

/**
 * One Gemini call that must return JSON matching `schema` (structured output via
 * generationConfig.responseSchema). No SDK: Node's built-in fetch is enough for
 * one JSON-in, JSON-out request, and it keeps this server dependency-free.
 */
export async function llmJson<T>(system: string, user: string, schema: Record<string, unknown>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  let resp: Response;
  try {
    resp = await fetch(`${GEMINI_API}/${config.aiModel}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': config.geminiApiKey ?? '' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: toGeminiSchema(schema),
          maxOutputTokens: 8192,
        },
      }),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  if (!resp.ok) throw new Error(`Gemini API error ${resp.status}: ${(await resp.text()).slice(0, 300)}`);
  const data = await resp.json() as {
    promptFeedback?: { blockReason?: string };
    candidates?: { finishReason?: string; content?: { parts?: { text?: string }[] } }[];
  };
  if (data.promptFeedback?.blockReason) throw new Error(`the model declined this request (${data.promptFeedback.blockReason})`);
  const candidate = data.candidates?.[0];
  if (!candidate) throw new Error('the model returned no response');
  if (candidate.finishReason === 'MAX_TOKENS') throw new Error('the model response was cut off');
  if (candidate.finishReason && candidate.finishReason !== 'STOP') {
    throw new Error(`the model declined this request (${candidate.finishReason})`);
  }
  const text = (candidate.content?.parts ?? []).map((p) => p.text ?? '').join('');
  return JSON.parse(text) as T;
}

export const aiAvailable = () => config.aiEnabled;
