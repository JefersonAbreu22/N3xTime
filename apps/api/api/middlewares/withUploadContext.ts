import { AsyncResource } from 'node:async_hooks';
import type { RequestHandler } from 'express';
import { MulterError } from 'multer';

export const withUploadContext = (upload: RequestHandler): RequestHandler => (req, res, next) => {
  // Incoming stream events can run outside the authentication's async context.
  // Capture it before reading the upload, including the error continuation.
  upload(req, res, AsyncResource.bind((error?: unknown) => {
    if (error instanceof MulterError) {
      // Invalid fields and upload limits are client errors, not internal failures.
      Object.assign(error, { statusCode: error.code === 'LIMIT_FILE_SIZE' ? 413 : 400 });
    }
    next(error);
  }));
};
