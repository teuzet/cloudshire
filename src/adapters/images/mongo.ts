import { Binary, type Db } from 'mongodb';
import type { Picture, PictureStore } from '../../ports/images.js';

/** Картинки в коллекции pictures той же базы: картинка острова — сотни килобайт, в документ влезает. */
export class MongoPictureStore implements PictureStore {
  constructor(private readonly db: Db) {}

  private get pictures() {
    return this.db.collection<{ _id: string; mime: string; bytes: Binary }>('pictures');
  }

  async save(key: string, picture: Picture): Promise<void> {
    await this.pictures.replaceOne({ _id: key }, { mime: picture.mime, bytes: new Binary(picture.bytes) }, { upsert: true });
  }

  async load(key: string): Promise<Picture | null> {
    const doc = await this.pictures.findOne({ _id: key });
    return doc ? { mime: doc.mime, bytes: doc.bytes.buffer } : null;
  }
}
