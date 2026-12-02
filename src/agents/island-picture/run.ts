/**
 * Картина острова на генезисе. Агент пишет по-английски, что видно в ЭТОМ городе;
 * раскладку острова и стиль код кладёт поверх сам, одинаково для всех городов.
 * Промпт и стиль перенесены из первой версии игры (src/game/islandImage.js, config/default.yaml).
 */

import type { WorldObject } from '../../core/city.js';
import { composeSystem, loadPrompt } from '../_shared/canon.js';
import { bullets, section } from '../_shared/format.js';
import { runStructured, type AgentDeps, type StructuredAgent } from '../_shared/runtime.js';
import { CONTENT_MAX, CONTENT_MIN, islandPictureSchema, type IslandPictureRaw } from './schema.js';

export interface IslandPictureInput {
  cityName: string;
  /** Что покровитель сам рассказал о городе до генезиса. */
  pitch: string;
  brief: string;
  /** Видимые объекты: из них агент берёт приметное. */
  objects: ReadonlyArray<Pick<WorldObject, 'type' | 'name' | 'description'>>;
}

const prompt = loadPrompt(import.meta.url);
const STYLE = loadPrompt(import.meta.url, 'style.md');
const WISH_MAX = 500;
/** Что можно увидеть сверху: люди, обычаи и тайны в кадр не идут. */
const VISIBLE_TYPES = new Set(['building', 'structure', 'landmark', 'district', 'settlement', 'site', 'resource']);

function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const last = cut.lastIndexOf(' ');
  return `${(last > max * 0.6 ? cut.slice(0, last) : cut).replace(/[\s,;:—-]+$/, '')}…`;
}

const LAYOUT = [
  'SCALE AND LAYOUT (mandatory, do not ignore):',
  'The island is LARGE. A compact city sits in the CENTER, occupying only a fraction of the land.',
  'Around the city — miles of countryside before any cliff: fields, orchards, woods, hamlets, tracks, quarries.',
  'The rim is far away: a distant drop into cloud, not touching the city walls.',
  'Do NOT paint a city that fills the island or sits on the brink. Do NOT crop so the streets meet the void.',
  'No sky-ships, no hanging harbors, no docks on the rim.',
].join('\n');

/** Финальный промпт рисовальщику: контент агента + раскладка + стиль. Экспорт для тестов. */
export function composeIslandPicturePrompt({ cityName, content, pitch }: { cityName: string; content: string; pitch: string }): string {
  const wish = clip(pitch, WISH_MAX);
  return [
    'Wide 3:2 establishing painting of ONE flying island, seen from a high distant vantage.',
    `The place is called ${cityName}; do not write the name or any other letters in the picture.`,
    LAYOUT,
    wish ? `The patron asked to see this — it MUST be visible and distinctive, not a generic substitute:\n${wish}` : '',
    'UNIQUE FEATURES OF THIS CITY (follow closely; this is not a generic sky-isle):',
    clip(content, CONTENT_MAX),
    'STYLE (obey strictly; every city in this world shares this medium; do not change it):',
    STYLE,
    'No text, captions, UI, frames, signatures, maps, flags with letters, or earth landmarks.',
  ]
    .filter(Boolean)
    .join('\n');
}

export const islandPicture: StructuredAgent<IslandPictureInput, IslandPictureRaw, string> = {
  name: 'island-picture',
  tool: 'submit_image_content',
  description: 'English visual brief: unique visible features of THIS city. No art-style, no lighting recipe.',
  schema: islandPictureSchema,
  system: ({ pitch }) =>
    composeSystem(
      ['world'],
      prompt,
      pitch.trim()
        ? `PATRON WISHES (must appear in the picture, prominent):\n${clip(pitch, WISH_MAX)}`
        : 'The patron left no visual wishes — pick the city’s own striking features.',
    ),
  user: ({ cityName, brief, objects }) =>
    [
      `City: ${cityName}.`,
      section('Brief', clip(brief, 2000)),
      section(
        'Places',
        bullets(
          objects
            .filter((o) => VISIBLE_TYPES.has(o.type))
            .slice(0, 16)
            .map((o) => `${o.name}: ${clip(o.description, 300)}`),
        ),
      ),
      'Call submit_image_content with English visual content only.',
    ]
      .filter(Boolean)
      .join('\n\n'),
  check: (raw) => (raw.content.length < CONTENT_MIN ? 'Слишком общо. Назови конкретные видимые черты ЭТОГО города.' : null),
  finish: (raw, { cityName, pitch }) => composeIslandPicturePrompt({ cityName, content: raw.content, pitch }),
};

/** Готовый промпт картины острова. */
export async function writeIslandPicturePrompt(deps: AgentDeps, input: IslandPictureInput): Promise<string> {
  return (await runStructured(deps, islandPicture, input)).value;
}
