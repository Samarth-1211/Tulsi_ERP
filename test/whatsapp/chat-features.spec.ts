import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BadRequestException } from '@nestjs/common';
import { Role, WhatsAppMessageDirection } from '@prisma/client';
import { AuthenticatedUser } from '../../src/common/decorators/current-user.decorator';
import { MetaWhatsAppClientService } from '../../src/modules/whatsapp-integration/services/meta-whatsapp-client.service';
import { WhatsAppMediaStorageService } from '../../src/modules/whatsapp-integration/services/whatsapp-media-storage.service';
import { WhatsAppMessagingService } from '../../src/modules/whatsapp-integration/services/whatsapp-messaging.service';

type Row = Record<string, any>;

const storage = new WhatsAppMediaStorageService({ get: () => undefined } as any);

const bytes = (...parts: (string | number[])[]) =>
  Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : Buffer.from(p))));
const pad = (b: Buffer, n = 64) => Buffer.concat([b, Buffer.alloc(Math.max(0, n - b.length), 0x20)]);

describe('outbound attachment detection', () => {
  const detect = (b: Buffer, name = '') => storage.detectOutboundType(b, name);

  it('recognises images, PDFs, video and audio by their first bytes', () => {
    assert.deepEqual(detect(pad(bytes([0xff, 0xd8, 0xff, 0xe0])))?.messageType, 'image');
    assert.equal(detect(pad(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))?.mimeType, 'image/png');
    assert.equal(detect(pad(bytes('%PDF-1.7')))?.messageType, 'document');

    const mp4 = detect(pad(bytes([0, 0, 0, 0x20], 'ftypisom')));
    assert.equal(mp4?.messageType, 'video');
    assert.equal(mp4?.mimeType, 'video/mp4');
    assert.equal(detect(pad(bytes([0, 0, 0, 0x20], 'ftyp3gp4')))?.mimeType, 'video/3gpp');

    // An M4A is an MP4 container too, but it's audio.
    assert.equal(detect(pad(bytes([0, 0, 0, 0x20], 'ftypM4A ')))?.messageType, 'audio');
    assert.equal(detect(pad(bytes('OggS')))?.mimeType, 'audio/ogg');
    assert.equal(detect(pad(bytes('ID3')))?.mimeType, 'audio/mpeg');
    assert.equal(detect(pad(bytes([0xff, 0xf1, 0x50])))?.mimeType, 'audio/aac');
    assert.equal(detect(pad(bytes('#!AMR\n')))?.mimeType, 'audio/amr');
  });

  it('applies WhatsApp\'s size cap per type', () => {
    assert.equal(detect(pad(bytes([0xff, 0xd8, 0xff])))?.maxBytes, 5 * 1024 * 1024);
    assert.equal(detect(pad(bytes([0, 0, 0, 0x20], 'ftypisom')))?.maxBytes, 16 * 1024 * 1024);
    assert.equal(detect(pad(bytes('%PDF-')))?.maxBytes, 50 * 1024 * 1024);
  });

  it('accepts Office and text documents only when the extension and the bytes agree', () => {
    const zip = pad(bytes([0x50, 0x4b, 0x03, 0x04]));
    const ole = pad(bytes([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1]));

    assert.equal(detect(zip, 'rates.xlsx')?.messageType, 'document');
    assert.match(detect(zip, 'rates.xlsx')!.mimeType, /spreadsheetml/);
    assert.equal(detect(ole, 'old.doc')?.mimeType, 'application/msword');
    assert.equal(detect(pad(bytes('Sheet,Rate\n18mm,3650')), 'rates.csv')?.mimeType, 'text/csv');

    // .docx that is really an OLE file, and a zip posing as .doc.
    assert.equal(detect(ole, 'fake.docx'), null);
    assert.equal(detect(zip, 'fake.doc'), null);
    // Binary renamed to .txt.
    assert.equal(detect(bytes('abc', [0, 1, 2], 'def'), 'note.txt'), null);
  });

  it('refuses anything else — executables, scripts, unknown bytes', () => {
    assert.equal(detect(pad(bytes('MZ')), 'setup.exe'), null);
    assert.equal(detect(pad(bytes('#!/bin/sh\n')), 'run.sh'), null);
    assert.equal(detect(pad(bytes('PK', [3, 4])), 'archive.zip'), null);
  });
});

describe('Meta message bodies', () => {
  const meta = new MetaWhatsAppClientService({ get: () => undefined } as any);

  it('quotes the replied-to message through context.message_id', () => {
    const quoted = meta.textMessageBody('911234567890', 'Yes, in stock', 'wamid.ABC');
    assert.deepEqual((quoted as any).context, { message_id: 'wamid.ABC' });
    assert.equal(quoted.text.body, 'Yes, in stock');
  });

  it('sends a plain message with no context when it is not a reply', () => {
    assert.equal('context' in meta.textMessageBody('911234567890', 'Hi'), false);
  });
});

// ---- service-level: reactions / limits ----------------------------

const actor = (userId: string, role: Role): AuthenticatedUser => ({ userId, role, orgId: 'org-1', email: `${userId}@t.dev` });
const AGENT = actor('agent-1', Role.CALLER);

function makeService(messages: Row[], metaCalls: string[] = []) {
  const lead = { id: 'lead-1', orgId: 'org-1', assignedToId: 'agent-1', assignedTo: { id: 'agent-1', managerId: 'mgr-a' } };
  const prisma = {
    lead: { findUnique: async () => lead },
    whatsAppMessage: {
      findFirst: async ({ where }: { where: Row }) =>
        messages.find((m) => (!where.id || m.id === where.id) && m.leadId === where.leadId) ?? null,
      update: async ({ where, data }: { where: Row; data: Row }) => {
        const row = messages.find((m) => m.id === where.id)!;
        Object.assign(row, data);
        return row;
      },
    },
  };
  const metaClient = {
    sendReaction: async () => {
      metaCalls.push('reaction');
      return {};
    },
  };
  return new WhatsAppMessagingService(prisma as any, {} as any, metaClient as any, storage);
}

const msg = (id: string, direction: WhatsAppMessageDirection, sentByUserId: string | null): Row => ({
  id,
  leadId: 'lead-1',
  direction,
  sentByUserId,
  waMessageId: `wamid.${id}`,
});

describe('reactions and attachment limits', () => {
  it('only reacts to customer messages, with a real emoji', async () => {
    const calls: string[] = [];
    const rows = [msg('out', WhatsAppMessageDirection.OUTBOUND, 'agent-1'), msg('in', WhatsAppMessageDirection.INBOUND, null)];
    const svc = makeService(rows, calls);

    await assert.rejects(svc.reactToMessage(AGENT, 'lead-1', 'out', '👍'), BadRequestException);
    await assert.rejects(svc.reactToMessage(AGENT, 'lead-1', 'in', 'thanks'), BadRequestException);
    assert.deepEqual(calls, []); // nothing reached Meta
  });

  it('rejects an oversized video before touching WhatsApp', async () => {
    const file = {
      buffer: pad(bytes([0, 0, 0, 0x20], 'ftypisom')),
      size: 17 * 1024 * 1024,
      originalname: 'tour.mp4',
    } as Express.Multer.File;
    await assert.rejects(
      makeService([]).sendMedia(AGENT, 'lead-1', file, undefined),
      (err: Error) => err instanceof BadRequestException && /videos up to 16 MB/.test(err.message),
    );
  });

  it("rejects a file type WhatsApp doesn't take", async () => {
    const file = { buffer: pad(bytes('MZ')), size: 64, originalname: 'setup.exe' } as Express.Multer.File;
    await assert.rejects(makeService([]).sendMedia(AGENT, 'lead-1', file, undefined), BadRequestException);
  });
});
