import type { HindranceEffect, ObjectType, Shape } from '../../core/rules.js';
import { block, briefLine, join, typesBlock, type ObjectBrief } from '../_shared/blocks.js';
import { canon, composeSystem, loadPrompt } from '../_shared/canon.js';
import { runStructured, type AgentDeps, type StructuredAgent } from '../_shared/runtime.js';
import { costumeSchema, type CostumeRaw } from './schema.js';

const prompt = loadPrompt(import.meta.url);

export const SHAPE_WORDS: Record<Shape, string> = {
  tension: 'растущее недовольство',
  threat: 'беда со сроком',
  hindrance: 'помеха в работе',
  accident: 'несчастный случай',
  opportunity: 'удобный случай',
  clock: 'отложенная перемена',
};

/** Кем новый участник приходится событию: по роду события. */
export const NEW_ROLE: Record<Shape, string> = {
  tension: 'тот, из-за кого растёт недовольство: люди, существа или вещь',
  threat: 'тот, кто несёт беду: люди, существа или вещь',
  hindrance: 'сама помеха: то, что стоит на пути работы, пока его не уберут, — завал, поток, порча, чужаки на месте работ',
  accident: 'то, что осталось после несчастья и мешает работе, пока его не уберут, — завал, пролом, порча',
  opportunity: 'находка или люди, которых город может обратить себе на пользу',
  clock: 'тот, кто стоит за переменой: люди, существа или вещь',
};

export interface CostumeInput {
  /** Скелет записи словаря или свободной динамики. */
  skeleton: string;
  shape: Shape;
  /** Работа или перемена, из-за которой событие возникло. */
  cause: string;
  /** Объект в роли и то, как причина его касается. */
  actor: { object: ObjectBrief; touch: string } | null;
  themes: string[];
  /** Имена для новых людей: «Айра (ж)». */
  names: string[];
  needsNew: boolean;
  /** Последние записи истории, из которой событие родилось: что уже случилось и где что теперь. */
  recent?: readonly string[];
  /** В наброске есть непонятное: у события может быть тайна. */
  mystery?: boolean;
}

export interface Costume {
  title: string;
  description: string;
  rumor: string;
  outburst: string;
  newObject: { type: ObjectType; name: string; description: string } | null;
  hindrance: { effect: HindranceEffect; counters: string[] } | null;
  /** Что на самом деле стоит за непонятным в событии: город узнает это, только если станет искать. */
  secret: { type: ObjectType; name: string; description: string } | null;
}

/** Тайна бывает у тянущегося события, в наброске которого есть непонятное. */
export function mayHideSecret(input: Pick<CostumeInput, 'shape' | 'mystery'>): boolean {
  return Boolean(input.mystery) && (input.shape === 'tension' || input.shape === 'threat' || input.shape === 'clock');
}

/** Род события, после которого на работе остаётся помеха. */
export function leavesHindrance(shape: Shape): boolean {
  return shape === 'hindrance' || shape === 'accident';
}

export const costumer: StructuredAgent<CostumeInput, CostumeRaw, Costume> = {
  name: 'costumer',
  tool: 'submit_costume',
  description: 'Конкретное событие города по общему наброску.',
  schema: costumeSchema,
  system: () => composeSystem([], prompt, canon('setting'), block('Виды частей города (type)', typesBlock())),
  user: ({ skeleton, shape, cause, actor, themes, names, needsNew, recent, mystery }) =>
    join(
      `Набросок: ${skeleton}`,
      recent?.length ? `Что уже случилось, по порядку:\n${recent.map((r) => `- ${r}`).join('\n')}` : null,
      `Род события: ${SHAPE_WORDS[shape]}`,
      `Причина: ${cause}`,
      actor ? `Участник: ${briefLine(actor.object)}\nКак причина его касается: ${actor.touch}` : 'Участник: само место работ и те, кто на нём трудится',
      themes.length ? `Темы города: ${themes.join('; ')}` : null,
      `Имена для новых людей: ${names.length ? names.join(', ') : 'личных имён не давай, называй людей по ремеслу'}`,
      needsNew ? `Нужен новый участник: да. Его роль в событии: ${NEW_ROLE[shape]}` : 'Нужен новый участник: нет',
      `Помеха после события: ${leavesHindrance(shape) ? 'да' : 'нет'}`,
      `Тайна у события: ${mayHideSecret({ shape, mystery }) ? 'может быть' : 'нет'}`,
    ),
  check: (raw, input) => {
    if (input.needsNew && !raw.new_object) return 'нужен новый участник в поле new_object';
    if (leavesHindrance(input.shape) && !raw.hindrance) return 'нужна помеха в поле hindrance';
    return null;
  },
  finish: (raw, input) => ({
    title: raw.title,
    description: raw.description,
    rumor: raw.rumor,
    outburst: raw.outburst,
    newObject: input.needsNew ? raw.new_object : null,
    hindrance: leavesHindrance(input.shape) ? raw.hindrance : null,
    secret: mayHideSecret(input) ? raw.secret : null,
  }),
};

export async function dressEvent(deps: AgentDeps, input: CostumeInput): Promise<Costume> {
  return (await runStructured(deps, costumer, input)).value;
}
