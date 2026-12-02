/**
 * Картины города. Сейчас одна: вид острова, рисуется на генезисе.
 * Картина — украшение: любая поломка оставляет город без неё и только пишет в лог.
 */

import type { City, WorldObject } from '../core/city.js';
import { writeIslandPicturePrompt } from '../agents/island-picture/run.js';
import type { Picture } from '../ports/images.js';
import type { FlowDeps } from './context.js';

export function islandPictureKey(cityId: string): string {
  return `islands/${cityId}`;
}

interface IslandSource {
  name: string;
  brief: string;
  objects: readonly WorldObject[];
}

/** Нарисовать остров. Генезис зовёт это заранее, параллельно со стартовой сценой. */
export async function drawIsland(deps: FlowDeps, city: IslandSource, pitch: string): Promise<Picture | null> {
  const pictures = deps.pictures;
  if (!pictures) return null;
  try {
    const prompt = await writeIslandPicturePrompt(deps.agents, {
      cityName: city.name,
      pitch,
      brief: city.brief,
      objects: city.objects.filter((o) => !o.hidden),
    });
    return await pictures.painter.paint({ purpose: 'island', prompt, ...pictures.settings.island });
  } catch (err) {
    deps.log?.warn('island_picture_failed', { city: city.name, error: String(err) });
    return null;
  }
}

/** Положить картину острова в хранилище. Вернёт ключ или null. */
export async function storeIsland(deps: FlowDeps, cityId: string, picture: Picture | null): Promise<string | null> {
  if (!picture || !deps.pictures) return null;
  const key = islandPictureKey(cityId);
  try {
    await deps.pictures.store.save(key, picture);
    return key;
  } catch (err) {
    deps.log?.warn('island_picture_failed', { cityId, error: String(err) });
    return null;
  }
}

/** Дорисовать остров уже живущему городу (города, поднятые до картин). */
export async function repaintIsland(deps: FlowDeps, cityId: string, pitch = ''): Promise<City | null> {
  const city = await deps.storage.getCity(cityId);
  if (!city) return null;
  const key = await storeIsland(deps, city.id, await drawIsland(deps, city, pitch));
  if (!key) return null;
  const fresh = (await deps.storage.getCity(cityId)) ?? city;
  return deps.storage.saveCity({ ...fresh, picture: key });
}
