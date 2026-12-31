import type { Config } from '../config.ts';
import { loadKnowledge } from '../rag/knowledge.ts';
import { KnowledgeIndex, OpenAICompatibleEmbedder, type Embedder } from '../rag/search.ts';
import type { Business } from '../types.ts';
import { Agent, type AgentOptions } from './agent.ts';
import { OpenAICompatibleChat, type ChatModel } from './model.ts';

/** One knowledge index per business: its profile plus its documents. */
export function buildKnowledge(businesses: Business[], docsDir: string, embedder?: Embedder): Map<string, KnowledgeIndex> {
  return new Map(businesses.map((b) => [b.id, new KnowledgeIndex(loadKnowledge(b, docsDir), embedder)]));
}

/** The agent for this deployment, or undefined when no LLM is configured or classify mode is chosen. */
export function buildAgent(
  cfg: Config,
  businesses: Business[],
  log?: (msg: string, extra?: Record<string, unknown>) => void,
  model?: ChatModel,
  extra: Pick<AgentOptions, 'onResult'> = {},
): Agent | undefined {
  const llm = cfg.llm;
  if (!model && (!llm || cfg.llmMode !== 'agent')) return undefined;
  const embedder = llm && cfg.embeddingsModel ? new OpenAICompatibleEmbedder({ ...llm, model: cfg.embeddingsModel }) : undefined;
  return new Agent(model ?? new OpenAICompatibleChat(llm!), buildKnowledge(businesses, cfg.docsDir, embedder), {
    maxSteps: cfg.agentMaxSteps,
    log,
    ...extra,
  });
}
