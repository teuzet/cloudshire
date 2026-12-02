import { describe, expect, it } from 'vitest';
import { mapLayout } from '../../src/core/world/map.js';
import { createObject } from '../../src/core/world/objects.js';
import { blankCity, rules } from '../helpers/fixtures.js';

describe('карта острова', () => {
  it('ставит по поясам, рядом с соседом, а то, что не стоит на земле, пропускает', () => {
    const r = rules();
    const c = blankCity();
    const hall = createObject(r, { id: 'hall', type: 'building', name: 'Ратуша', description: '', day: 0 });
    hall.place = { zone: 'heart', bearing: null, near: null };
    const arsenal = createObject(r, { id: 'arsenal', type: 'building', name: 'Арсенал', description: '', day: 0 });
    arsenal.place = { zone: 'heart', bearing: null, near: 'hall' };
    const fields = createObject(r, { id: 'fields', type: 'resource', name: 'Поля', description: '', day: 0 });
    fields.place = { zone: 'fields', bearing: 'n', near: null };
    const custom = createObject(r, { id: 'custom', type: 'site', name: 'Нигде', description: '', day: 0 });
    custom.place = { zone: null, bearing: null, near: null };
    const unplaced = createObject(r, { id: 'raw', type: 'building', name: 'Без места', description: '', day: 0 });
    c.objects.push(hall, arsenal, fields, custom, unplaced);
    const pts = new Map(mapLayout(c, c.objects).map((p) => [p.id, p]));
    expect([...pts.keys()].sort()).toEqual(['arsenal', 'fields', 'hall']);
    const d = (a: string, b: string) => Math.hypot(pts.get(a)!.x - pts.get(b)!.x, pts.get(a)!.y - pts.get(b)!.y);
    expect(d('arsenal', 'hall')).toBeLessThan(0.2);
    expect(pts.get('fields')!.y).toBeLessThan(-0.5);
    for (const p of pts.values()) expect(Math.hypot(p.x, p.y)).toBeLessThanOrEqual(0.951);
  });
});
