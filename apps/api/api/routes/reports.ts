import { Router } from 'express';
import {
  closeMonthlyClosing,
  getAttendanceReport,
  getDailySheetReport,
  getHrSummary,
  getCumulativeBankHours,
  getMonthlyClosings,
  previewMonthlyClosing,
  reopenMonthlyClosing,
  getRemoteRecords,
  listPayrollAbsenceSettlements,
  createPayrollAbsenceSettlement,
  reversePayrollAbsenceSettlement,
  previewBankHoursCompensation,
  listBankHoursCompensations,
  createBankHoursCompensation,
  reverseBankHoursCompensation,
} from '../controllers/reportController.js';
import { authenticate, authorize } from '../middlewares/authMiddleware.js';

const router = Router();
router.get('/bank-hours-compensations/preview', authenticate, authorize(['admin', 'manager']), previewBankHoursCompensation);
router.get('/bank-hours-compensations', authenticate, authorize(['admin', 'manager', 'employee']), listBankHoursCompensations);
router.post('/bank-hours-compensations', authenticate, authorize(['admin', 'manager']), createBankHoursCompensation);
router.post('/bank-hours-compensations/:id/reverse', authenticate, authorize(['admin', 'manager']), reverseBankHoursCompensation);
router.get('/payroll-absence-settlements', authenticate, authorize(['admin', 'manager', 'employee']), listPayrollAbsenceSettlements);
router.post('/payroll-absence-settlements', authenticate, authorize(['admin']), createPayrollAbsenceSettlement);
router.post('/payroll-absence-settlements/:id/reverse', authenticate, authorize(['admin']), reversePayrollAbsenceSettlement);

router.get('/hr-summary', authenticate, getHrSummary);
router.get('/cumulative-bank-hours', authenticate, authorize(['admin', 'manager', 'employee']), getCumulativeBankHours);
router.get('/attendance', authenticate, getAttendanceReport);
router.get('/remote-records', authenticate, authorize(['admin', 'manager']), getRemoteRecords);
router.get('/daily-sheet', authenticate, getDailySheetReport);
router.get('/monthly-closures', authenticate, authorize(['admin', 'manager']), getMonthlyClosings);
router.get('/monthly-closures/preview', authenticate, authorize(['admin', 'manager']), previewMonthlyClosing);
router.post('/monthly-closures/close', authenticate, authorize(['admin']), closeMonthlyClosing);
router.post('/monthly-closures/reopen', authenticate, authorize(['admin']), reopenMonthlyClosing);

export default router;
