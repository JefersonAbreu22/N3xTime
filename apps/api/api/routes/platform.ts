import { Router } from 'express';
import { tenantDumpUpload } from '../middlewares/tenantDumpUpload.js';
import { authenticate, authorize } from '../middlewares/authMiddleware.js';
import { platformTransferRateLimiter } from '../middlewares/security.js';
import {
  accessCompany,
  bootstrapPlatformSession,
  createCompanyAdmin,
  listCompanies,
  listCompanyAdmins,
  listPlatformLogs,
  provisionCompany,
  updateCompany,
  updateCompanyAdmin,
  updateCompanyStatus,
} from '../controllers/platformController.js';
import { backupCompanyTenant, importCompanyTenant, listCompanyTransfers } from '../controllers/tenantTransferController.js';

const router = Router();
router.post('/auth/session', authenticate, bootstrapPlatformSession);
router.get('/companies', authenticate, authorize(['platform_admin']), listCompanies);
router.post('/companies', authenticate, authorize(['platform_admin']), provisionCompany);
router.patch('/companies/:id', authenticate, authorize(['platform_admin']), updateCompany);
router.post('/companies/:id/access', authenticate, authorize(['platform_admin']), accessCompany);
router.get('/companies/:id/admins', authenticate, authorize(['platform_admin']), listCompanyAdmins);
router.post('/companies/:id/admins', authenticate, authorize(['platform_admin']), createCompanyAdmin);
router.put('/companies/:id/admins/:userId', authenticate, authorize(['platform_admin']), updateCompanyAdmin);
router.patch('/companies/:id/status', authenticate, authorize(['platform_admin']), updateCompanyStatus);
router.get('/companies/:id/backup', authenticate, authorize(['platform_admin']), platformTransferRateLimiter, backupCompanyTenant);
router.post('/companies/:id/import', authenticate, authorize(['platform_admin']), platformTransferRateLimiter, tenantDumpUpload, importCompanyTenant);
router.get('/companies/:id/transfers', authenticate, authorize(['platform_admin']), listCompanyTransfers);
router.get('/logs', authenticate, authorize(['platform_admin']), listPlatformLogs);

export default router;
