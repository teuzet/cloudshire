import { describe, expect, it } from 'vitest';
import { miniappView } from '../../src/clients/miniapp/view.js';
import { createFront } from '../../src/core/world/fronts.js';
import { createObject } from '../../src/core/world/objects.js';
import { blankCity, rules } from '../helpers/fixtures.js';

function city() {
  const r = rules();
  const c = blankCity();
  const mill = createObject(r, { id: 'obj_mill', type: 'building', name: 'Старая мельница', description: 'Скрипит.', day: 0 });
  const secret = createObject(r, { id: 'obj_secret', type: 'mystery', name: 'Подкупленный мельник', description: 'Тайна.', day: 0, hidden: true });
  c.objects.push(mill, secret);
  const front = createFront({ id: 'front_fire', form: 'threat', origin: 'story', title: 'Пожар у мельницы', description: 'Огонь подбирается к мельнице.', capacity: 30, deadlineDay: 40, refs: ['obj_mill', 'obj_secret'], day: 0 });
  c.fronts.push(front);
  c.chronicle.push({ id: 'chr_1', day: 2, text: 'У мельницы заметили дым.', source: 'complication', frontId: 'front_fire' });
  return c;
}

describe('вид мини-аппки', () => {
  it('показывает видимое и не выдаёт скрытого', () => {
    const view = miniappView(rules(), city(), 5);
    const json = JSON.stringify(view);
    expect(json).toContain('Старая мельница');
    expect(json).not.toContain('Подкупленный мельник');
    expect(view.stories[0]?.touches.map((t) => t.name)).toEqual(['Старая мельница']);
  });

  it('история без ведущего: срок есть, работы нет, последнее из хроники', () => {
    const story = miniappView(rules(), city(), 5).stories[0]!;
    expect(story.lead).toBeNull();
    expect(story.work).toBeNull();
    expect(story.deadline?.game).toBe('недели');
    expect(story.latest?.text).toContain('дым');
  });

  it('устройство мира наружу не выходит', () => {
    const json = JSON.stringify(miniappView(rules(), city(), 5));
    for (const field of ['capacity', 'progress', 'stake', 'risk', 'statEffect', 'ratePerDay', 'hidden']) expect(json).not.toContain(`"${field}"`);
  });
});

describe('летопись мини-аппки', () => {
  it('служебные записи наказа в летопись не идут', () => {
    const c = city();
    c.chronicle.push({ id: 'chr_2', day: 3, text: 'Маршал по наказу встал сдерживать беду до слова покровителя.', source: 'steward', frontId: 'front_fire' });
    const view = miniappView(rules(), c, 5);
    expect(view.chronicle.map((e) => e.text)).toEqual(['У мельницы заметили дым.']);
    expect(view.stories[0]?.latest?.text).toContain('дым');
  });
});
