/**
 * Карта острова. Где стоит объект, говорит модель словами (пояс, сторона света, что рядом);
 * координаты считает код. Город в центре острова, вокруг поля, дальше край.
 */

import { BEARINGS, type City, type MapZone, type ObjectPlace, type WorldObject } from '../city.js';

export { BEARINGS, MAP_ZONES, type Bearing, type MapZone, type ObjectPlace } from '../city.js';

/** Что можно поставить на карту. Люди, обычаи, умения живут в городе, но точки на земле не имеют. */
export const MAPPABLE = new Set<WorldObject['type']>(['building', 'structure', 'landmark', 'district', 'settlement', 'site', 'resource', 'threat', 'mystery']);

/** Вещи, у которых есть одна точка на земле: рядом с ними можно встать. */
const POINTLIKE = new Set<WorldObject['type']>(['building', 'structure', 'landmark', 'district']);

/** Пояса как доли радиуса острова: от и до. */
const RINGS: Record<MapZone, [number, number]> = {
  heart: [0, 0.2],
  town: [0.2, 0.38],
  outskirts: [0.38, 0.48],
  fields: [0.55, 0.82],
  edge: [0.82, 0.94],
};

/** Радиус города на карте: внутри него улицы. */
export const TOWN_RADIUS = 0.5;

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

export interface MapPoint {
  id: string;
  x: number;
  y: number;
  zone: MapZone;
}

/**
 * Точки на карте в долях радиуса острова (центр 0,0; север вверху). Объект «рядом с» встаёт возле
 * соседа; вложенный без своего места — внутри родителя. Потом точки расталкиваются, чтобы не слипались.
 */
export function mapLayout(city: Pick<City, 'objects'>, visible: readonly WorldObject[]): MapPoint[] {
  const byId = new Map(visible.map((o) => [o.id, o]));
  const out = new Map<string, MapPoint>();
  const placeOf = (o: WorldObject): ObjectPlace | null => o.place ?? null;

  const anchorOf = (o: WorldObject, seen: Set<string>): MapPoint | null => {
    if (out.has(o.id)) return out.get(o.id)!;
    if (seen.has(o.id)) return null;
    seen.add(o.id);
    const place = placeOf(o);
    // «Рядом» имеет смысл у точечных вещей; рядом с полями или кварталом — значит просто в том же поясе.
    const nearRaw = place?.near ? byId.get(place.near) : o.parentId ? byId.get(o.parentId) : undefined;
    const near = nearRaw && POINTLIKE.has(nearRaw.type) ? nearRaw : undefined;
    const r = hash(o.id);
    if (place?.zone) {
      const [lo, hi] = RINGS[place.zone];
      const base = place.bearing ? BEARINGS.indexOf(place.bearing) * (Math.PI / 4) : r * Math.PI * 2;
      const nearPt = near ? anchorOf(near, seen) : null;
      if (nearPt && !place.bearing) {
        const a = r * Math.PI * 2;
        return set(o.id, nearPt.x + Math.sin(a) * 0.07, nearPt.y - Math.cos(a) * 0.07, place.zone);
      }
      const a = base + (hash(`${o.id}a`) - 0.5) * (place.bearing ? 0.6 : 0);
      const d = place.zone === 'heart' ? hi * hash(`${o.id}d`) : lo + (hi - lo) * hash(`${o.id}d`);
      return set(o.id, Math.sin(a) * d, -Math.cos(a) * d, place.zone);
    }
    if (place && place.zone === null) return null;
    const parentPt = near ? anchorOf(near, seen) : null;
    if (parentPt && MAPPABLE.has(o.type)) {
      const a = r * Math.PI * 2;
      return set(o.id, parentPt.x + Math.sin(a) * 0.06, parentPt.y - Math.cos(a) * 0.06, parentPt.zone);
    }
    return null;
  };
  const set = (id: string, x: number, y: number, zone: MapZone): MapPoint => {
    const p = { id, x, y, zone };
    out.set(id, p);
    return p;
  };

  for (const o of visible) if (MAPPABLE.has(o.type)) anchorOf(o, new Set());
  relax([...out.values()]);
  void city;
  return [...out.values()];
}

/** Растолкать точки, чтобы подписи не легли друг на друга, и удержать их на острове. */
function relax(points: MapPoint[]): void {
  const min = 0.1;
  for (let step = 0; step < 60; step++) {
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) {
        const a = points[i]!;
        const b = points[j]!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 1e-6;
        if (d >= min) continue;
        const push = (min - d) / 2;
        a.x -= (dx / d) * push;
        a.y -= (dy / d) * push;
        b.x += (dx / d) * push;
        b.y += (dy / d) * push;
      }
    }
    for (const p of points) {
      const d = Math.hypot(p.x, p.y);
      if (d > 0.95) {
        p.x *= 0.95 / d;
        p.y *= 0.95 / d;
      }
    }
  }
  for (const p of points) {
    p.x = Math.round(p.x * 1000) / 1000;
    p.y = Math.round(p.y * 1000) / 1000;
  }
}
