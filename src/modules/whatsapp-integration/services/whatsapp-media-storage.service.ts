import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'crypto';
import { createReadStream, createWriteStream, ReadStream } from 'fs';
import { mkdir, stat, unlink, writeFile } from 'fs/promises';
import { join, resolve } from 'path';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import type { ReadableStream as WebReadableStream } from 'stream/web';

// WhatsApp's own cap on any media file we download.
export const MAX_WHATSAPP_MEDIA_BYTES = 100 * 1024 * 1024;

// What a CRM user may attach from the chat, with WhatsApp's own per-type
// caps: images 5 MB, video and audio 16 MB, documents 100 MB (we stop at 50).
export const MAX_OUTBOUND_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_OUTBOUND_VIDEO_BYTES = 16 * 1024 * 1024;
export const MAX_OUTBOUND_AUDIO_BYTES = 16 * 1024 * 1024;
export const MAX_OUTBOUND_DOCUMENT_BYTES = 50 * 1024 * 1024;

export type OutboundMessageType = 'image' | 'video' | 'audio' | 'document';

export interface OutboundMediaType {
  messageType: OutboundMessageType;
  mimeType: string;
  ext: string;
  maxBytes: number;
}

const MAX_BY_TYPE: Record<OutboundMessageType, number> = {
  image: MAX_OUTBOUND_IMAGE_BYTES,
  video: MAX_OUTBOUND_VIDEO_BYTES,
  audio: MAX_OUTBOUND_AUDIO_BYTES,
  document: MAX_OUTBOUND_DOCUMENT_BYTES,
};

const ascii = (b: Buffer, from: number, to: number) => b.subarray(from, to).toString('latin1');
const ZIP_MAGIC = (b: Buffer) => b[0] === 0x50 && b[1] === 0x4b && (b[2] === 0x03 || b[2] === 0x05);
const OLE_MAGIC = (b: Buffer) => b.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]));
const LOOKS_LIKE_TEXT = (b: Buffer) => !b.subarray(0, 8192).includes(0);

// Office / text documents can't be told apart by their first bytes alone
// (a .docx and a .xlsx are both zips), so the file name's extension picks the
// MIME type and the first bytes must still match that family.
const DOCUMENT_BY_EXT: Record<string, { mimeType: string; matches: (b: Buffer) => boolean }> = {
  '.doc': { mimeType: 'application/msword', matches: OLE_MAGIC },
  '.docx': { mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', matches: ZIP_MAGIC },
  '.xls': { mimeType: 'application/vnd.ms-excel', matches: OLE_MAGIC },
  '.xlsx': { mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', matches: ZIP_MAGIC },
  '.ppt': { mimeType: 'application/vnd.ms-powerpoint', matches: OLE_MAGIC },
  '.pptx': { mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', matches: ZIP_MAGIC },
  '.txt': { mimeType: 'text/plain', matches: LOOKS_LIKE_TEXT },
  '.csv': { mimeType: 'text/csv', matches: LOOKS_LIKE_TEXT },
};

/** Names the media type of an ISO-base-media file (mp4 family) from its `ftyp` brand. */
function isoMediaType(b: Buffer): Omit<OutboundMediaType, 'maxBytes'> | null {
  if (ascii(b, 4, 8) !== 'ftyp') return null;
  const brand = ascii(b, 8, 12);
  if (brand === 'M4A ' || brand === 'M4B ') return { messageType: 'audio', mimeType: 'audio/mp4', ext: '.m4a' };
  if (brand.startsWith('3gp')) return { messageType: 'video', mimeType: 'video/3gpp', ext: '.3gp' };
  return { messageType: 'video', mimeType: 'video/mp4', ext: '.mp4' };
}

// Recognised by the file's first bytes, not the browser-reported type.
const SNIFFERS: ((b: Buffer, fileName: string) => Omit<OutboundMediaType, 'maxBytes'> | null)[] = [
  // The PDF header may sit anywhere in the first 1 KB.
  (b) => (b.subarray(0, 1024).includes('%PDF-') ? { messageType: 'document', mimeType: 'application/pdf', ext: '.pdf' } : null),
  (b) => (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? { messageType: 'image', mimeType: 'image/jpeg', ext: '.jpg' } : null),
  (b) =>
    b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      ? { messageType: 'image', mimeType: 'image/png', ext: '.png' }
      : null,
  (b) => isoMediaType(b),
  (b) => (ascii(b, 0, 4) === 'OggS' ? { messageType: 'audio', mimeType: 'audio/ogg', ext: '.ogg' } : null),
  (b) => (ascii(b, 0, 5) === '#!AMR' ? { messageType: 'audio', mimeType: 'audio/amr', ext: '.amr' } : null),
  (b) =>
    ascii(b, 0, 3) === 'ID3' || (b[0] === 0xff && (b[1] & 0xe6) === 0xe2)
      ? { messageType: 'audio', mimeType: 'audio/mpeg', ext: '.mp3' }
      : null,
  // ADTS AAC: 0xFFF1 / 0xFFF9 (MPEG-4 / MPEG-2, no CRC).
  (b) => (b[0] === 0xff && (b[1] === 0xf1 || b[1] === 0xf9) ? { messageType: 'audio', mimeType: 'audio/aac', ext: '.aac' } : null),
  (b, fileName) => {
    const ext = /\.[a-z0-9]+$/i.exec(fileName)?.[0].toLowerCase() ?? '';
    const doc = DOCUMENT_BY_EXT[ext];
    return doc && doc.matches(b) ? { messageType: 'document', mimeType: doc.mimeType, ext } : null;
  },
];

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'audio/ogg': '.ogg',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'audio/aac': '.aac',
  'audio/amr': '.amr',
  'video/mp4': '.mp4',
  'video/3gpp': '.3gp',
  'application/pdf': '.pdf',
  'application/msword': '.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
  'application/vnd.ms-excel': '.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
  'application/vnd.ms-powerpoint': '.ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  'text/plain': '.txt',
  'text/csv': '.csv',
};

/**
 * WhatsApp media on the backend's local disk under UPLOADS_DIR/whatsapp-media
 * — the same volume as brochures and lead sheets: inbound files (images,
 * voice notes, documents…) copied out of Meta, and the images and PDFs CRM
 * users send from the chat. Files are named by a random key;
 * the WhatsAppMessage row holds the key, original name and type.
 */
@Injectable()
export class WhatsAppMediaStorageService {
  private readonly logger = new Logger(WhatsAppMediaStorageService.name);
  private readonly dir: string;

  constructor(config: ConfigService) {
    this.dir = resolve(config.get<string>('UPLOADS_DIR') || join(process.cwd(), 'uploads'), 'whatsapp-media');
  }

  /** Streams a download to disk and returns its storage key and size. */
  async save(body: ReadableStream<Uint8Array>, mimeType: string | undefined): Promise<{ key: string; size: number }> {
    const ext = EXTENSIONS[(mimeType ?? '').split(';')[0].trim()] ?? '';
    const key = `${randomUUID()}${ext}`;
    const path = join(this.dir, key);

    await mkdir(this.dir, { recursive: true });
    await pipeline(Readable.fromWeb(body as unknown as WebReadableStream), createWriteStream(path));

    const { size } = await stat(path);
    if (size > MAX_WHATSAPP_MEDIA_BYTES) {
      await unlink(path).catch(() => undefined);
      throw new Error(`Media is larger than ${MAX_WHATSAPP_MEDIA_BYTES / 1024 / 1024} MB`);
    }
    return { key, size };
  }

  /** The kind of attachment a chat upload is, or null when it isn't one we send. */
  detectOutboundType(buffer: Buffer, fileName = ''): OutboundMediaType | null {
    for (const sniff of SNIFFERS) {
      const type = sniff(buffer, fileName);
      if (type) return { ...type, maxBytes: MAX_BY_TYPE[type.messageType] };
    }
    return null;
  }

  /** Writes a file sent from the chat and returns its storage key. */
  async saveOutbound(buffer: Buffer, type: OutboundMediaType): Promise<string> {
    const key = `${randomUUID()}${type.ext}`;
    await mkdir(this.dir, { recursive: true });
    await writeFile(join(this.dir, key), buffer);
    return key;
  }

  /** The stored file, or null when it's missing from disk. */
  async open(key: string): Promise<{ stream: ReadStream; size: number } | null> {
    // Keys are generated here (uuid + ext) — reject anything else so a
    // tampered row can't point outside the media folder.
    if (!/^[0-9a-f-]{36}(\.[a-z0-9]+)?$/i.test(key)) return null;
    const path = join(this.dir, key);
    const info = await stat(path).catch(() => null);
    return info?.isFile() ? { stream: createReadStream(path), size: info.size } : null;
  }

  /** Best-effort: a file already gone is fine, anything else is logged, not thrown. */
  async delete(key: string): Promise<void> {
    if (!/^[0-9a-f-]{36}(\.[a-z0-9]+)?$/i.test(key)) return;
    try {
      await unlink(join(this.dir, key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.logger.warn(`Could not delete WhatsApp media file ${key}: ${error}`);
      }
    }
  }
}
