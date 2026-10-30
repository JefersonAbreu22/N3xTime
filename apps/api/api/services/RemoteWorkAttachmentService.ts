import { createHash } from 'node:crypto';
import { Op, type Transaction } from 'sequelize';
import { RemoteWorkAttachment, type RemoteWorkSession } from '../models/RemoteWork.js';
import { RemoteWorkError } from './RemoteWorkService.js';

export const MAX_REMOTE_PRINT_BYTES = 5 * 1024 * 1024;
type PrintFile = Pick<Express.Multer.File, 'buffer' | 'mimetype' | 'originalname' | 'size'>;
export function validateRemoteWorkPrint(file: PrintFile) {
  const data = file.buffer;
  if (!data?.length || data.length > MAX_REMOTE_PRINT_BYTES) throw new RemoteWorkError(413, 'Cada print deve ter até 5 MB.');
  let mime: string | null = null;
  if (data.length >= 45 && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && data.readUInt32BE(8) === 13 && data.toString('ascii', 12, 16) === 'IHDR' && data.readUInt32BE(16) > 0 && data.readUInt32BE(20) > 0 && data.toString('ascii', data.length - 8, data.length - 4) === 'IEND') mime = 'image/png';
  else if (data.length >= 16 && data[0] === 255 && data[1] === 216 && data[2] === 255 && data[data.length - 2] === 255 && data[data.length - 1] === 217) mime = 'image/jpeg';
  else if (data.length >= 20 && data.toString('ascii', 0, 4) === 'RIFF' && data.readUInt32LE(4) + 8 === data.length && data.toString('ascii', 8, 12) === 'WEBP' && ['VP8 ', 'VP8L', 'VP8X'].includes(data.toString('ascii', 12, 16))) mime = 'image/webp';
  if (!mime || mime !== file.mimetype) throw new RemoteWorkError(400, 'O conteúdo do arquivo não corresponde a uma imagem PNG, JPG ou WEBP válida.');
  const extension = mime === 'image/png' ? '.png' : mime === 'image/jpeg' ? '.jpg' : '.webp';
  const name = (file.originalname || 'print').replace(/\\/g, '/').split('/').pop()!.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\.[^.]*$/, '').slice(0, 200) || 'print';
  return { buffer: data, filename: `${name}${extension}`, mime_type: mime, byte_size: data.length, sha256: createHash('sha256').update(data).digest('hex') };
}
export const remotePrintFiles = (files: Express.Request['files']) => {
  if (!files) return [];
  if (!Array.isArray(files) || files.length > 5) throw new RemoteWorkError(400, 'Anexe até 5 prints por envio.');
  return files.map(validateRemoteWorkPrint);
};

// Caller holds the session lock: the declaration, bytes and history commit together.
export async function storeRemoteWorkPrints(session: RemoteWorkSession, stage: RemoteWorkAttachment['stage'], files: ReturnType<typeof remotePrintFiles>, transaction: Transaction, checkInId?: number) {
  if (!files.length) return [];
  const contextKey = stage === 'check_in' ? `check_in:${checkInId}` : stage;
  const unique = [...new Map(files.map(file => [file.sha256, file])).values()];
  const existing = await RemoteWorkAttachment.findAll({ where: { session_id: session.id, context_key: contextKey, sha256: { [Op.in]: unique.map(file => file.sha256) } }, attributes: ['sha256'], transaction });
  const hashes = new Set(existing.map(file => file.sha256));
  const pending = unique.filter(file => !hashes.has(file.sha256));
  if (await RemoteWorkAttachment.count({ where: { session_id: session.id }, transaction }) + pending.length > 30) throw new RemoteWorkError(409, 'Esta jornada já atingiu o limite de 30 prints.');
  const created: RemoteWorkAttachment[] = [];
  for (const file of pending) created.push(await RemoteWorkAttachment.create({ session_id: session.id, stage, context_key: contextKey, check_in_id: checkInId ?? null, event_id: null, filename: file.filename, mime_type: file.mime_type, byte_size: file.byte_size, sha256: file.sha256, file_data: file.buffer }, { transaction }));
  return created;
}
