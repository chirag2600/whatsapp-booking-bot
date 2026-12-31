import type { Schema } from './schema.ts';

/** Messages in the OpenAI Chat Completions shape, which OpenAI, Gemini, Groq, OpenRouter and Ollama all accept. */
export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string }; // arguments is a JSON string, as the API sends it
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Schema;
}

export interface ModelTurn {
  content: string | null;
  toolCalls: ToolCall[];
}

/** One call to a chat model. The agent loop is written against this, so tests and evals can swap in a scripted model. */
export interface ChatModel {
  readonly name: string;
  complete(req: { messages: ChatMessage[]; tools: ToolSpec[] }): Promise<ModelTurn>;
}

export interface ChatModelConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs?: number;
  temperature?: number;
}

/** Chat Completions client with function calling. No SDK, just fetch. */
export class OpenAICompatibleChat implements ChatModel {
  readonly name: string;
  private cfg: ChatModelConfig;

  constructor(cfg: ChatModelConfig) {
    this.cfg = cfg;
    this.name = cfg.model;
  }

  async complete(req: { messages: ChatMessage[]; tools: ToolSpec[] }): Promise<ModelTurn> {
    const res = await fetch(`${this.cfg.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.cfg.apiKey}` },
      signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 12_000),
      body: JSON.stringify({
        model: this.cfg.model,
        temperature: this.cfg.temperature ?? 0,
        messages: req.messages,
        tools: req.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })),
        tool_choice: 'auto',
      }),
    });
    if (!res.ok) throw new Error(`LLM HTTP ${res.status}`);
    const data = (await res.json()) as {
      choices?: { message?: { content?: string | null; tool_calls?: Partial<ToolCall>[] } }[];
    };
    const msg = data.choices?.[0]?.message;
    if (!msg) throw new Error('LLM returned no message');
    const toolCalls: ToolCall[] = (msg.tool_calls ?? []).map((c, i) => ({
      id: c.id || `call_${i}`, // some providers leave ids out
      type: 'function',
      function: { name: String(c.function?.name ?? ''), arguments: String(c.function?.arguments ?? '{}') },
    }));
    return { content: typeof msg.content === 'string' ? msg.content : null, toolCalls };
  }
}

/**
 * Plays back model turns written in advance. Used by unit tests and by the offline evals, where the
 * point is to test everything around the model: tools, checks, the loop and the fallbacks.
 */
export class ScriptedModel implements ChatModel {
  readonly name = 'scripted';
  readonly seen: ChatMessage[][] = [];
  private turns: (ModelTurn | Error)[];

  constructor(turns: (ModelTurn | Error)[]) {
    this.turns = [...turns];
  }

  async complete(req: { messages: ChatMessage[]; tools: ToolSpec[] }): Promise<ModelTurn> {
    this.seen.push(structuredClone(req.messages));
    const next = this.turns.shift();
    if (!next) throw new Error('scripted model ran out of turns');
    if (next instanceof Error) throw next;
    return next;
  }

  get remaining(): number {
    return this.turns.length;
  }
}

let callSeq = 0;
/** Shorthand for scripted turns: call('check_availability', { service_id: 'cleaning' }) */
export function call(name: string, args: Record<string, unknown> | string): ModelTurn {
  return {
    content: null,
    toolCalls: [{ id: `call_${++callSeq}`, type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } }],
  };
}
export function say(content: string): ModelTurn {
  return { content, toolCalls: [] };
}
