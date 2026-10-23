import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Readable } from 'node:stream';
import { randomToken } from '../common/crypto.js';

/**
 * Content-addressed blob storage. Blobs are keyed by their SHA-256, so identical files
 * across versions and pages are stored once. Each blob row records which driver holds it,
 * so new drivers (e.g. S3) can be added without migrating existing data.
 */
export interface StorageDriver {
  readonly name: string;
  /** Stores bytes and returns their sha256 hex hash. Idempotent. */
  put(data: Buffer): Promise<string>;
  /** Streams a blob, optionally a byte range (inclusive end) for HTTP Range requests. */
  get(hash: string, range?: { start: number; end: number }): Readable;
  read(hash: string): Promise<Buffer>;
  exists(hash: string): Promise<boolean>;
  delete(hash: string): Promise<void>;
}

export const STORAGE = Symbol('STORAGE');

export class LocalDiskDriver implements StorageDriver {
  readonly name = 'local';

  constructor(private readonly root: string) {}

  private pathFor(hash: string): string {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error('Invalid blob hash');
    return join(this.root, 'sha256', hash.slice(0, 2), hash.slice(2, 4), hash);
  }

  async put(data: Buffer): Promise<string> {
    const hash = createHash('sha256').update(data).digest('hex');
    const target = this.pathFor(hash);
    if (await this.exists(hash)) return hash;
    await mkdir(dirname(target), { recursive: true });
    // Write to a temp file and rename, so a crash never leaves a half-written blob under its final name.
    const tmp = `${target}.${randomToken(6)}.tmp`;
    await writeFile(tmp, data);
    await rename(tmp, target);
    return hash;
  }

  get(hash: string, range?: { start: number; end: number }): Readable {
    return createReadStream(this.pathFor(hash), range);
  }

  async read(hash: string): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of this.get(hash)) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  }

  async exists(hash: string): Promise<boolean> {
    try {
      await stat(this.pathFor(hash));
      return true;
    } catch {
      return false;
    }
  }

  async delete(hash: string): Promise<void> {
    await rm(this.pathFor(hash), { force: true });
  }
}
