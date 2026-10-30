import multer from 'multer';
import { withUploadContext } from './withUploadContext.js';

const types = new Set(['image/png', 'image/jpeg', 'image/webp']);
export const remoteWorkAttachmentUpload = withUploadContext(multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 5, fields: 8, fieldSize: 16 * 1024, parts: 13 },
  fileFilter: (_req, file, callback) => {
    if (types.has(file.mimetype)) callback(null, true);
    else callback(Object.assign(new Error('Envie prints em PNG, JPG ou WEBP.'), { statusCode: 400 }));
  },
}).array('prints', 5));
