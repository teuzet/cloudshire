import fs from 'node:fs/promises';
import path from 'node:path';
import type { Picture, PictureStore } from '../../ports/images.js';

const EXT: Record<string, string> = { 'image/webp': 'webp', 'image/png': 'png', 'image/jpeg': 'jpg' };
const MIME = Object.fromEntries(Object.entries(EXT).map(([m, e]) => [e, m]));

/** Картинки файлами: <dir>/<key>.<ext>. Ключ — только буквы, цифры, «_», «-» и «/». */
export class FilePictureStore implements PictureStore {
  constructor(private readonly dir: string) {}

  private base(key: string): string {
    if (!/^[\w-]+(\/[\w-]+)*$/.test(key)) throw new Error(`плохой ключ картинки: ${key}`);
    return path.join(this.dir, key);
  }

  async save(key: string, picture: Picture): Promise<void> {
    const file = `${this.base(key)}.${EXT[picture.mime] ?? 'bin'}`;
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, picture.bytes);
  }

  async load(key: string): Promise<Picture | null> {
    const base = this.base(key);
    for (const [ext, mime] of Object.entries(MIME)) {
      try {
        return { bytes: await fs.readFile(`${base}.${ext}`), mime };
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    }
    return null;
  }
}
