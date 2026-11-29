import { join } from '../_shared/blocks.js';
import { composeSystem, loadPrompt } from '../_shared/canon.js';
import { runStructured, type AgentDeps, type StructuredAgent } from '../_shared/runtime.js';
import { reachSchema, type ReachRaw } from './schema.js';

const prompt = loadPrompt(import.meta.url);

export interface ReachInput {
  /** Что за работа: описание поиска. */
  work: string;
  /** Что откроется, когда поиск доведут: название и описание скрытого. */
  prize: string;
  /** Как велено действовать, словами покровителя. */
  manner: string;
}

/** Что даст способ: и знание, и доступ; только знание; или только то, что видно снаружи. */
export interface Reach {
  mode: ReachRaw['mode'];
  /** Каким путём придёт знание, или докуда дойдёт работа. */
  how: string;
  /** Что не пускает к найденному, когда о нём только узнают. */
  barrier: string | null;
}

export const reachJudge: StructuredAgent<ReachInput, ReachRaw, Reach> = {
  name: 'reach-judge',
  tool: 'submit_reach',
  description: 'Что даст этот способ работы: и знание, и доступ; только знание; или только то, что видно снаружи.',
  schema: reachSchema,
  system: () => composeSystem([], prompt),
  user: ({ work, prize, manner }) => join(`Работа: ${work}`, `Что найдут в конце: ${prize}`, `Как велено действовать: «${manner}»`),
  finish: (raw) => ({ mode: raw.mode, how: raw.how, barrier: raw.mode === 'know' ? (raw.barrier?.trim() || null) : null }),
};

export async function judgeReach(deps: AgentDeps, input: ReachInput): Promise<Reach> {
  return (await runStructured(deps, reachJudge, input)).value;
}
