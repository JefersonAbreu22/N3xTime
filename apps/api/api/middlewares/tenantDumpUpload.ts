import multer from 'multer';
import { withUploadContext } from './withUploadContext.js';

export const tenantDumpUpload = withUploadContext(multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => callback(null, /\.sql$/i.test(file.originalname)),
}).single('dump'));
