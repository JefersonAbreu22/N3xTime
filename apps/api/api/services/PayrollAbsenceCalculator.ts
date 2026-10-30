// Payroll settlements affect only the outstanding bank balance. Attendance,
// required hours and the original absence remain unchanged.
export const applyPayrollAbsenceSettlement = (
  rawBalanceMinutes: number,
  isAbsence: boolean,
  recordedMinutes: number,
) => {
  const payrollSettledMinutes = isAbsence
    ? Math.min(Math.max(Math.trunc(recordedMinutes), 0), Math.max(-rawBalanceMinutes, 0))
    : 0;
  return { rawBalanceMinutes, payrollSettledMinutes, balanceMinutes: rawBalanceMinutes + payrollSettledMinutes };
};
