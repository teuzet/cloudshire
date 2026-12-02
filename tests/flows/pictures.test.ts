import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import { FakePainter, MemoryPictureStore } from '../../src/adapters/images/fake.js';
import { FilePictureStore } from '../../src/adapters/images/file.js';
import { toolReply } from '../../src/adapters/llm/fake.js';
import { parsePictureSettings } from '../../src/agents/_shared/settings.js';
import { composeIslandPicturePrompt } from '../../src/agents/island-picture/run.js';
import { runGenesis } from '../../src/flows/onboarding.js';
import { repaintIsland } from '../../src/flows/pictures.js';
import { miniappView } from '../../src/clients/miniapp/view.js';
import { readYaml } from '../../src/clients/app.js';
import { scriptGenesis } from '../helpers/genesis.js';
import { stand } from '../helpers/game.js';

const SETTINGS = { island: { model: 'img', size: '1536x1024', quality: 'medium' } as const };
const CONTENT = 'Terraced quarries cut into a steep grey island, slate roofs, a bell on a lone crag above the fields.';

async function genesisStand(painter: FakePainter) {
  const s = await stand();
  const store = new MemoryPictureStore();
  s.deps.pictures = { painter, store, settings: SETTINGS };
  scriptGenesis(s.llm, s.r, { cityName: 'Мерв', patronName: 'Алаэр' });
  s.llm.always('island-picture', () => toolReply('submit_image_content', { content: CONTENT }));
  await s.deps.storage.saveDraft({
    ownerId: 'u1',
    messages: [],
    seed: { cityName: 'Мерв', patronName: 'Алаэр', patronGender: 'female', pitch: 'Каменотёсы и колокол на скале' },
    status: 'generating',
    revision: 0,
  });
  return { ...s, store };
}

describe('картина острова', () => {
  test('генезис рисует остров: бриф агента, раскладка и стиль в промпте, картина в хранилище', async () => {
    const painter = new FakePainter();
    const s = await genesisStand(painter);
    const city = await runGenesis(s.deps, 'u1');
    expect(city?.picture).toBe(`islands/${city!.id}`);
    expect(s.store.pictures.has(city!.picture!)).toBe(true);
    expect(painter.calls).toHaveLength(1);
    const req = painter.calls[0]!;
    expect(req).toMatchObject({ purpose: 'island', model: 'img', size: '1536x1024', quality: 'medium' });
    expect(req.prompt).toContain(CONTENT);
    expect(req.prompt).toContain('SCALE AND LAYOUT');
    expect(req.prompt).toContain('Northern-Renaissance');
    expect(req.prompt).toContain('Каменотёсы и колокол на скале');
    // Агенту уходят пожелания покровителя, а скрытое в кадр не попадает.
    const call = s.llm.callsTo('island-picture')[0]!;
    expect(call.system).toContain('PATRON WISHES');
    const hidden = city!.objects.find((o) => o.hidden)!;
    expect(JSON.stringify(call.messages)).not.toContain(hidden.name);
    // Мини-аппка получает адрес картины.
    expect(miniappView(s.r, city!, city!.createdDay).city.picture).toBe(`picture/islands/${city!.id}`);
  });

  test('рисовальщик сломался: город поднимается без картины', async () => {
    const s = await genesisStand(new FakePainter(true));
    const city = await runGenesis(s.deps, 'u1');
    expect(city?.name).toBe('Мерв');
    expect(city?.picture).toBeUndefined();
    expect(miniappView(s.r, city!, city!.createdDay).city.picture).toBeNull();
  });

  test('без картин генезис не зовёт агента картины', async () => {
    const s = await genesisStand(new FakePainter());
    delete s.deps.pictures;
    const city = await runGenesis(s.deps, 'u1');
    expect(city).not.toBeNull();
    expect(s.llm.callsTo('island-picture')).toHaveLength(0);
  });

  test('старому городу картину можно дорисовать', async () => {
    const s = await genesisStand(new FakePainter());
    const store = s.deps.pictures!;
    delete s.deps.pictures;
    const city = await runGenesis(s.deps, 'u1');
    s.deps.pictures = store;
    const again = await repaintIsland(s.deps, city!.id);
    expect(again?.picture).toBe(`islands/${city!.id}`);
    expect((await s.deps.storage.getCity(city!.id))?.picture).toBe(`islands/${city!.id}`);
  });

  test('промпт без пожеланий покровителя обходится без их блока', () => {
    const prompt = composeIslandPicturePrompt({ cityName: 'Мерв', content: CONTENT, pitch: '' });
    expect(prompt).not.toContain('The patron asked');
    expect(prompt.startsWith('Wide 3:2')).toBe(true);
  });

  test('файловое хранилище картин: запись, чтение, чужой ключ отбит', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pictures-'));
    const store = new FilePictureStore(dir);
    await store.save('islands/c1', { bytes: new Uint8Array([1, 2, 3]), mime: 'image/webp' });
    const back = await store.load('islands/c1');
    expect(back?.mime).toBe('image/webp');
    expect([...back!.bytes]).toEqual([1, 2, 3]);
    expect(await store.load('islands/c2')).toBeNull();
    await expect(store.load('../secret')).rejects.toThrow(/ключ/);
  });

  test('настройки картин из config/agents.yaml разбираются', () => {
    expect(parsePictureSettings(readYaml('config/agents.yaml'))?.island.quality).toBe('medium');
    expect(parsePictureSettings({ default: {} })).toBeNull();
    expect(() => parsePictureSettings({ pictures: { island: { model: 'x', size: '1x1', quality: 'medium' } } })).toThrow(/картин/);
  });
});
