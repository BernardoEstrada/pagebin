import { BadRequestException, PayloadTooLargeException } from '@nestjs/common';
import yauzl from 'yauzl';
import yazl from 'yazl';
import type { RawFile } from './upload.js';

const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;

/**
 * Extracts a zip held in memory. Enforces the unpacked size limit while reading
 * (zip-bomb safe) and skips directories and symlinks. Path safety is checked later
 * by the shared normalizer.
 */
export async function extractZip(buffer: Buffer, maxBytes: number, maxFiles: number): Promise<RawFile[]> {
  let zip: yauzl.ZipFile;
  try {
    zip = await yauzl.fromBufferPromise(buffer, { lazyEntries: true, validateEntrySizes: true, strictFileNames: false });
  } catch {
    throw new BadRequestException('That file is not a valid zip archive.');
  }

  const files: RawFile[] = [];
  let total = 0;

  return new Promise<RawFile[]>((resolve, reject) => {
    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      zip.close();
      reject(err);
    };
    zip.on('error', () => fail(new BadRequestException('The zip archive is corrupted.')));
    zip.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(files);
    });
    zip.on('entry', (entry: yauzl.Entry) => {
      const name = entry.fileName;
      const mode = (entry.externalFileAttributes >>> 16) & S_IFMT;
      if (name.endsWith('/') || mode === S_IFLNK) {
        zip.readEntry();
        return;
      }
      if (files.length >= maxFiles) return fail(new PayloadTooLargeException(`A page can have at most ${maxFiles} files.`));
      if (total + entry.uncompressedSize > maxBytes) return fail(tooLarge(maxBytes));

      zip.openReadStream(entry, (err, stream) => {
        if (err || !stream) return fail(new BadRequestException(`Could not read "${name}" from the zip.`));
        const chunks: Buffer[] = [];
        let size = 0;
        stream.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (total + size > maxBytes) {
            stream.destroy();
            fail(tooLarge(maxBytes));
            return;
          }
          chunks.push(chunk);
        });
        stream.on('error', () => fail(new BadRequestException(`Could not read "${name}" from the zip.`)));
        stream.on('end', () => {
          total += size;
          files.push({ path: name, data: Buffer.concat(chunks) });
          zip.readEntry();
        });
      });
    });
    zip.readEntry();
  });
}

/** Builds a zip from files. Returns the archive as a readable stream. */
export function createZip(files: Array<{ path: string; data: Buffer }>): NodeJS.ReadableStream {
  const zip = new yazl.ZipFile();
  for (const f of files) zip.addBuffer(f.data, f.path);
  zip.end();
  return zip.outputStream;
}

function tooLarge(maxBytes: number) {
  return new PayloadTooLargeException(`Pages are limited to ${Math.round(maxBytes / 1024 / 1024)} MB unpacked.`);
}
