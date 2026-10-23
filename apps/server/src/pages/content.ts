import { BadRequestException } from '@nestjs/common';
import { pageContentSchema } from '@pagebin/shared';
import type { AppConfig } from '../config/config.js';
import { ZodPipe } from '../common/http.js';
import type { ContentInput } from './pages.service.js';
import { extractZip } from './zip.js';

/** Parses page content + metadata from either a JSON body or a multipart upload. */
export async function readContent(
  body: Record<string, unknown>,
  files: Express.Multer.File[] | undefined,
  config: AppConfig,
): Promise<{ meta: Record<string, unknown>; content: ContentInput }> {
  const limits = config.limits;

  if (files?.length || typeof body.meta === 'string') {
    let meta: Record<string, unknown>;
    let paths: unknown[];
    try {
      meta = body.meta ? (JSON.parse(String(body.meta)) as Record<string, unknown>) : {};
      paths = body.paths ? (JSON.parse(String(body.paths)) as unknown[]) : [];
    } catch {
      throw new BadRequestException('meta and paths must be JSON.');
    }
    if (typeof body.html === 'string') return { meta, content: { html: body.html } };
    if (typeof body.markdown === 'string') return { meta, content: { markdown: body.markdown } };
    const list = files ?? [];
    if (list.length === 1 && /\.zip$/i.test(list[0]!.originalname)) {
      return { meta, content: { files: await extractZip(list[0]!.buffer, limits.maxPageBytes, limits.maxFiles) } };
    }
    return {
      meta,
      content: {
        files: list.map((f, i) => ({ path: typeof paths[i] === 'string' ? (paths[i] as string) : f.originalname, data: f.buffer })),
      },
    };
  }

  const parsed = new ZodPipe(pageContentSchema).transform(body);
  const { html, markdown, files: jsonFiles, ...meta } = { ...body, ...parsed };
  if (jsonFiles) {
    return {
      meta,
      content: {
        files: jsonFiles.map((f) => ({
          path: f.path,
          data: Buffer.from(f.content, f.encoding === 'base64' ? 'base64' : 'utf8'),
        })),
      },
    };
  }
  return { meta, content: { html, markdown } };
}
