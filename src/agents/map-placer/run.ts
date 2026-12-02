import type { MapZone, Bearing, ObjectPlace } from '../../core/city.js';
import { TYPE_WORDS, join, type ObjectBrief } from '../_shared/blocks.js';
import { composeSystem, loadPrompt } from '../_shared/canon.js';
import { runStructured, type AgentDeps, type StructuredAgent } from '../_shared/runtime.js';
import { placesSchema, type PlacesRaw } from './schema.js';

const prompt = loadPrompt(import.meta.url);

export interface PlacerInput {
  /** Описание города: где что стоит. */
  city: string;
  /** Уже на карте. */
  placed: Array<{ id: string; name: string; zone: MapZone }>;
  /** Что поставить; inside — внутри чего объект по устройству города. */
  todo: Array<ObjectBrief & { inside: { id: string; name: string } | null }>;
}

export const mapPlacer: StructuredAgent<PlacerInput, PlacesRaw, Map<string, ObjectPlace>> = {
  name: 'map-placer',
  tool: 'submit_places',
  description: 'Где на острове стоят части города.',
  schema: placesSchema,
  system: () => composeSystem([], prompt),
  user: ({ city, placed, todo }) =>
    join(
      `Город:\n${city}`,
      `Уже стоят на карте:\n${placed.length ? placed.map((p) => `- ${p.id} — ${p.name} (${p.zone})`).join('\n') : 'пока ничего'}`,
      `Поставить:\n${todo
        .map((o) => `- ${o.id} — «${o.name}», ${TYPE_WORDS[o.type]}${o.inside ? `, внутри: ${o.inside.name} (${o.inside.id})` : ''}. ${o.description}`)
        .join('\n')}`,
    ),
  check: (raw, input) => {
    const want = new Set(input.todo.map((o) => o.id));
    const got = new Set(raw.places.map((p) => p.id));
    const missing = [...want].filter((id) => !got.has(id));
    if (missing.length) return `нет мест для: ${missing.join(', ')}; верни запись на каждую часть из списка «Поставить»`;
    const known = new Set([...want, ...input.placed.map((p) => p.id)]);
    const bad = raw.places.find((p) => p.near && !known.has(p.near));
    if (bad) return `near «${bad.near}» у ${bad.id}: такого id нет ни в «Уже стоят», ни в «Поставить»`;
    return null;
  },
  finish: (raw, input) => {
    const want = new Set(input.todo.map((o) => o.id));
    const out = new Map<string, ObjectPlace>();
    for (const p of raw.places) {
      if (!want.has(p.id)) continue;
      out.set(p.id, {
        zone: p.zone === 'nowhere' ? null : p.zone,
        bearing: p.bearing === 'any' ? null : (p.bearing as Bearing),
        near: p.near && p.near !== p.id ? p.near : null,
      });
    }
    return out;
  },
};

export async function placeOnMap(deps: AgentDeps, input: PlacerInput): Promise<Map<string, ObjectPlace>> {
  return (await runStructured(deps, mapPlacer, input)).value;
}
