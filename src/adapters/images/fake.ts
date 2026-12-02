import type { PaintRequest, Painter, Picture, PictureStore } from '../../ports/images.js';

/** Рисовальщик для тестов: запоминает запросы, отдаёт крошечную картинку или падает. */
export class FakePainter implements Painter {
  readonly calls: PaintRequest[] = [];

  constructor(private readonly fail = false) {}

  async paint(req: PaintRequest): Promise<Picture> {
    this.calls.push(req);
    if (this.fail) throw new Error('рисовальщик сломался');
    return { bytes: new Uint8Array([82, 73, 70, 70]), mime: 'image/webp' };
  }
}

export class MemoryPictureStore implements PictureStore {
  readonly pictures = new Map<string, Picture>();

  async save(key: string, picture: Picture): Promise<void> {
    this.pictures.set(key, picture);
  }

  async load(key: string): Promise<Picture | null> {
    return this.pictures.get(key) ?? null;
  }
}
