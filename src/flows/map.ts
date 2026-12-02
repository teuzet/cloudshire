/**
 * Карта острова: разместить части города, у которых ещё нет места. Пробная вещь: пока зовётся
 * только из мини-аппки скриптом, в генезис и день города не встроена.
 */

import type { City, WorldObject } from '../core/city.js';
import { MAPPABLE } from '../core/world/map.js';
import { visibleObjects } from '../core/world/objects.js';
import type { AgentDeps } from '../agents/_shared/runtime.js';
import { placeOnMap } from '../agents/map-placer/run.js';

const BATCH = 25;

/** Разместить видимое без места. Возвращает, сколько объектов получили место. */
export async function placeCity(agents: AgentDeps, city: City): Promise<number> {
  const visible = visibleObjects(city);
  const byId = new Map(visible.map((o) => [o.id, o]));
  const todo = visible.filter((o) => MAPPABLE.has(o.type) && o.place === undefined && !o.temporary);
  let done = 0;
  for (let i = 0; i < todo.length; i += BATCH) {
    const chunk = todo.slice(i, i + BATCH);
    const placed = visible.filter((o) => o.place?.zone).map((o) => ({ id: o.id, name: o.name, zone: o.place!.zone! }));
    const places = await placeOnMap(agents, {
      city: city.description.slice(0, 4000),
      placed,
      todo: chunk.map((o: WorldObject) => {
        const parent = o.parentId ? byId.get(o.parentId) : undefined;
        return { id: o.id, type: o.type, name: o.name, description: o.description, inside: parent ? { id: parent.id, name: parent.name } : null };
      }),
    });
    for (const o of chunk) {
      const p = places.get(o.id);
      if (p) {
        o.place = p;
        done++;
      }
    }
  }
  return done;
}
