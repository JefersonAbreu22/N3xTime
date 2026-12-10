import { Router } from 'express';
import { getSmtpStatus, sendSmtpTestEmail, getDailyAttendanceEmails, retryDailyAttendanceEmail } from '../controllers/emailController.js';
import { authenticate, authorize } from '../middlewares/authMiddleware.js';

const router = Router();

router.get('/smtp/status', authenticate, authorize(['admin']), getSmtpStatus);
router.post('/smtp/test', authenticate, authorize(['admin']), sendSmtpTestEmail);
router.get('/daily-attendance', authenticate, authorize(['admin']), getDailyAttendanceEmails);
router.post('/daily-attendance/:id/retry', authenticate, authorize(['admin']), retryDailyAttendanceEmail);

export default router;
