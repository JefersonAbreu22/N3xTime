import ExcelJS from 'exceljs';
import { Op } from 'sequelize';
import { TimeRecord } from '../models/TimeRecord.js';
import { User } from '../models/User.js';
import { CompanyProfile } from '../models/CompanyProfile.js';
import { WorkSchedule } from '../models/WorkSchedule.js';
import { EmployeeRequest } from '../models/EmployeeRequest.js';
import { Holiday } from '../models/Holiday.js';
import { BankHoursCompensation } from '../models/BankHoursCompensation.js';
import { PayrollAbsenceSettlement } from '../models/PayrollAbsenceSettlement.js';
import { MonthlyClosing } from '../models/MonthlyClosing.js';
import { getManagedUserIds } from '../utils/leadership.js';
import { buildAttendanceMetrics, getScheduleSummary, shouldRequireWorkday, type AttendanceDay } from './AttendanceMetricsService.js';
import { getTimeRangeMinutes } from './AttendanceCalculator.js';
import { loadScheduleVersions, scheduleForDate } from './UserScheduleService.js';
import { bankHoursLeaveView, type BankHoursLeave } from './BankHoursCompensation.js';

export const DAILY_ATTENDANCE_TIME_ZONE = 'America/Sao_Paulo';
export const DAILY_ATTENDANCE_CRON = '30 22 * * *';
export const attendanceDate = (now = new Date()) => new Intl.DateTimeFormat('en-CA', {
  timeZone: DAILY_ATTENDANCE_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(now);
export const attendanceCutoff = (date: string) => new Date(`${date}T22:30:00-03:00`);
const displayDate = (date: string) => date.split('-').reverse().join('/');
const displayTime = (time: Date) => new Intl.DateTimeFormat('pt-BR', {
  timeZone: DAILY_ATTENDANCE_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}).format(new Date(time));

export type AttendanceEmailRow = {
  userId: number; name: string; date: string;
  entry: string | null; lunchStart: string | null; lunchEnd: string | null; exit: string | null;
  recordCount: number; pendingCount: number; unclassifiedCount: number;
  balanceMinutes?: number | null;
  balanceStatus?: 'extra' | 'deficit' | 'balanced' | 'compensation' | 'pending';
  balanceProvisional?: boolean;
  observations?: string[];
};
export type DailyAttendanceReport = {
  companyName: string; leaderName: string; date: string; cutoffAt: string; rows: AttendanceEmailRow[];
};
type ReportEmployee = Pick<User, 'id' | 'name'>;
type ReportPunch = Pick<TimeRecord, 'id' | 'user_id' | 'record_type' | 'record_time' | 'status'>;
const typeFields = { entry: 'entry', lunch_start: 'lunchStart', lunch_end: 'lunchEnd', exit: 'exit' } as const;
const headers = ['Colaborador', 'Data', 'Entrada', 'Saída almoço', 'Retorno almoço', 'Saída', 'Saldo do dia', 'Observações'];
const requestLabels: Record<EmployeeRequest['request_type'], string> = {
  external_work: 'Trabalho externo', day_off: 'Folga', vacation: 'Férias', medical_certificate: 'Atestado', declaration: 'Declaração', time_adjustment: 'Ajuste de ponto',
};
const approvedRequestLabels: Record<EmployeeRequest['request_type'], string> = {
  external_work: 'Trabalho externo aprovado', day_off: 'Folga aprovada', vacation: 'Férias aprovadas',
  medical_certificate: 'Atestado aprovado', declaration: 'Declaração aprovada', time_adjustment: 'Ajuste de ponto aprovado',
};
const balanceColor = (row: AttendanceEmailRow) => row.balanceStatus === 'extra' ? '#176e50' : row.balanceStatus === 'deficit' ? '#ac3333'
  : row.balanceStatus === 'compensation' ? '#98651f' : '#626e7a';
const hoursLabel = (minutes: number) => `${String(Math.floor(Math.abs(minutes) / 60)).padStart(2, '0')}h${String(Math.abs(minutes) % 60).padStart(2, '0')}`;

export const formatAttendanceDayBalance = (row: AttendanceEmailRow) => {
  if (row.balanceMinutes === null || row.balanceMinutes === undefined || row.balanceStatus === 'pending') return 'A apurar';
  const amount = row.balanceMinutes;
  const label = row.balanceStatus === 'compensation' ? `Compensação -${hoursLabel(amount)}`
    : amount > 0 ? `Extra +${hoursLabel(amount)}` : amount < 0 ? `Déficit -${hoursLabel(amount)}` : 'Equilibrado 00h00';
  return label + (row.balanceProvisional ? ' (provisório)' : '');
};

type RowRequest = Pick<EmployeeRequest, 'request_type' | 'status' | 'absence_start_time' | 'absence_end_time'>;
export type AttendanceEmailDayDetails = {
  employee: User; records: ReportPunch[]; schedule: WorkSchedule | null;
  requests?: RowRequest[]; holiday?: Pick<Holiday, 'name' | 'is_paid'> | null;
  compensations?: BankHoursLeave[]; payrollSettledMinutes?: number; frozenDay?: AttendanceDay;
  profile?: CompanyProfile | null; now?: Date;
};

export const enrichAttendanceEmailRow = (row: AttendanceEmailRow, details: AttendanceEmailDayDetails): AttendanceEmailRow => {
  const date = row.date;
  const now = details.now ?? attendanceCutoff(date);
  const approved = (details.requests ?? []).filter(request => request.status === 'approved');
  const pending = (details.requests ?? []).filter(request => request.status === 'pending');
  const fullDayJustified = approved.some(request => !['external_work', 'time_adjustment'].includes(request.request_type)
    && (request.request_type !== 'declaration' || !request.absence_start_time || !request.absence_end_time));
  const partials = approved.filter(request => request.request_type === 'declaration' && request.absence_start_time && request.absence_end_time);
  const partialMinutes = partials.reduce((sum, request) => sum + getTimeRangeMinutes(request.absence_start_time, request.absence_end_time), 0);
  const partialStart = partials.map(request => request.absence_start_time!).sort()[0];
  const external = approved.some(request => request.request_type === 'external_work');
  const leaves = details.compensations ?? [];
  const nonWorkingFrom = details.employee.status === 'suspended' ? details.employee.suspension_start_date : null;
  const noon = new Date(`${date}T12:00:00Z`);
  const dayRecords = details.records.filter(record => record.user_id === row.userId && record.status !== 'rejected'
    && attendanceDate(new Date(record.record_time)) === date && new Date(record.record_time) <= attendanceCutoff(date));
  const day = details.frozenDay ?? buildAttendanceMetrics(dayRecords as TimeRecord[], details.schedule, {
    start: noon, end: noon, now, timeZone: DAILY_ATTENDANCE_TIME_ZONE,
    holidayDates: new Set(details.holiday?.is_paid ? [date] : []),
    unpaidHolidayDates: new Set(details.holiday && !details.holiday.is_paid ? [date] : []),
    allHolidayDates: new Set(details.holiday ? [date] : []), justifiedAbsenceDates: new Set(fullDayJustified ? [date] : []),
    externalWorkDates: new Set(external ? [date] : []),
    partialAbsenceMinutesByDate: new Map([[date, partialMinutes]]), partialAbsenceStartTimeByDate: partialStart ? new Map([[date, partialStart]]) : undefined,
    bankHoursLeavesByDate: new Map([[date, leaves]]), payrollSettlementsByDate: new Map([[date, details.payrollSettledMinutes ?? 0]]),
    nightShiftStart: details.profile?.night_shift_start ?? '22:00', nightShiftEnd: details.profile?.night_shift_end ?? '05:00',
    lateToleranceMinutes: details.profile?.late_tolerance_minutes ?? 5, lunchToleranceMinutes: details.profile?.lunch_tolerance_minutes ?? 10,
    hireDate: details.employee.hire_date, nonWorkingFromDate: nonWorkingFrom,
  }).dailyBalances[0];
  const observations = approved.map(request => `${approvedRequestLabels[request.request_type]}${request.request_type === 'declaration' && request.absence_start_time && request.absence_end_time ? ` (${request.absence_start_time} às ${request.absence_end_time})` : ''}`);
  observations.push(...pending.map(request => `${requestLabels[request.request_type]}: solicitação pendente de aprovação`));
  if (details.holiday) observations.push(`Feriado: ${details.holiday.name}`);
  if (nonWorkingFrom && date >= nonWorkingFrom) observations.push('Afastamento ou suspensão de vínculo cadastrado para a data');
  if (leaves.length) observations.push(`Folga compensatória (banco de horas): ${hoursLabel(leaves.reduce((sum, leave) => sum + leave.minutes, 0))}`);
  if (details.payrollSettledMinutes) observations.push(`Débito quitado em folha: ${hoursLabel(details.payrollSettledMinutes)}`);
  const summary = getScheduleSummary(details.schedule);
  const scheduledWorkday = summary && shouldRequireWorkday({ dateKey: date, requiredMinutesPerDay: summary.daily_workload_minutes,
    workDays: summary.work_days, customWorkload: summary.custom_workload, holidayDates: new Set(), justifiedAbsenceDates: new Set(), hireDate: details.employee.hire_date });
  if (!row.recordCount && summary && !scheduledWorkday && !details.holiday && !fullDayJustified && !leaves.length && !external) observations.push('Folga conforme a jornada vigente');
  if (!row.recordCount && !observations.length) observations.push('Sem marcações e sem justificativa aprovada para o dia');
  if (row.unclassifiedCount) observations.push('Há marcações sem tipo definido; confira o espelho de ponto');
  const incomplete = row.recordCount > 0 && (!row.entry || !row.exit || !day.hasCompleteJourney
    || Boolean(row.lunchStart) !== Boolean(row.lunchEnd));
  const openWithoutPunches = row.recordCount === 0 && date >= attendanceDate(now) && day.expectedMinutes > 0 && !external && !fullDayJustified && !leaves.some(leave => leave.mode === 'full_day');
  let balanceMinutes: number | null = day.balanceMinutes;
  if ((!details.schedule || incomplete || openWithoutPunches) && !details.frozenDay) {
    balanceMinutes = null;
    observations.push(!details.schedule ? 'Jornada não definida para a data; saldo não apurado' : incomplete ? 'Marcações incompletas; saldo depende de ajuste' : 'Saldo depende do encerramento e da apuração do dia');
  }
  if (row.pendingCount) observations.push('Há marcações aguardando aprovação');
  const compensatedOnly = day.compensatedMinutes > 0 && day.balanceMinutes < 0 && day.balanceMinutes + day.compensatedMinutes === 0;
  return { ...row, balanceMinutes, balanceStatus: balanceMinutes === null ? 'pending' : compensatedOnly ? 'compensation' : balanceMinutes > 0 ? 'extra' : balanceMinutes < 0 ? 'deficit' : 'balanced',
    balanceProvisional: row.pendingCount > 0 || pending.length > 0, observations: [...new Set(observations)] };
};

export const buildAttendanceEmailRows = (employees: ReportEmployee[], records: ReportPunch[], date: string): AttendanceEmailRow[] => {
  const rows = new Map(employees.map(employee => [employee.id, {
    userId: employee.id, name: employee.name, date, entry: null, lunchStart: null, lunchEnd: null, exit: null,
    recordCount: 0, pendingCount: 0, unclassifiedCount: 0,
  } as AttendanceEmailRow]));
  const sorted = [...records].sort((a, b) => new Date(a.record_time).getTime() - new Date(b.record_time).getTime() || a.id - b.id);
  for (const record of sorted) {
    const row = rows.get(record.user_id);
    if (!row || record.status === 'rejected' || attendanceDate(new Date(record.record_time)) !== date || new Date(record.record_time) > attendanceCutoff(date)) continue;
    row.recordCount++;
    if (record.status === 'pending_approval') row.pendingCount++;
    const field = typeFields[record.record_type as keyof typeof typeFields];
    // Match the timesheet: the last non-rejected punch of each type is displayed.
    if (field) row[field] = displayTime(record.record_time);
    else row.unclassifiedCount++;
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR') || a.userId - b.userId);
};

export const getDailyAttendanceEmployees = async (leaderId: number, date: string) => {
  const ids = await getManagedUserIds(leaderId, null, 'view_time_records');
  if (!ids.length) return [];
  return User.findAll({ where: {
    id: { [Op.in]: ids }, status: { [Op.ne]: 'inactive' }, requires_time_tracking: true,
    [Op.or]: [{ hire_date: null }, { hire_date: { [Op.lte]: date } }],
  }, attributes: ['id', 'name', 'status', 'hire_date', 'suspension_start_date'],
  include: [{ model: WorkSchedule, as: 'schedule', required: false }], order: [['name', 'ASC']] });
};

export const buildDailyAttendanceReport = async (leader: User, date: string, employees: User[]): Promise<DailyAttendanceReport> => {
  const cutoff = attendanceCutoff(date);
  await loadScheduleVersions(employees);
  const ids = employees.map(user => user.id);
  const [profile, records, requests, holiday, compensations, settlements, closing] = await Promise.all([
    CompanyProfile.findOne(),
    TimeRecord.findAll({ where: {
      user_id: { [Op.in]: employees.map(user => user.id) }, status: { [Op.ne]: 'rejected' },
      record_time: { [Op.between]: [new Date(`${date}T00:00:00-03:00`), cutoff] }, created_at: { [Op.lte]: cutoff },
    }, attributes: ['id', 'user_id', 'record_type', 'record_time', 'status'], order: [['record_time', 'ASC'], ['id', 'ASC']] }),
    EmployeeRequest.findAll({ where: { user_id: { [Op.in]: ids }, target_date: date, status: { [Op.in]: ['approved', 'pending'] },
      created_at: { [Op.lte]: cutoff }, [Op.or]: [{ reviewed_at: null }, { reviewed_at: { [Op.lte]: cutoff } }] },
    attributes: ['user_id', 'request_type', 'status', 'absence_start_time', 'absence_end_time'] }),
    Holiday.findOne({ where: { holiday_date: date }, attributes: ['name', 'is_paid'] }),
    BankHoursCompensation.findAll({ where: { user_id: { [Op.in]: ids }, leave_date: date, reversed_at: null, created_at: { [Op.lte]: cutoff } } }),
    PayrollAbsenceSettlement.findAll({ where: { user_id: { [Op.in]: ids }, absence_date: date, reversed_at: null, created_at: { [Op.lte]: cutoff } }, attributes: ['user_id', 'minutes'] }),
    MonthlyClosing.findOne({ where: { status: 'closed', period_start: { [Op.lte]: date }, period_end: { [Op.gte]: date } }, attributes: ['snapshot'] }),
  ]);
  const employeeMap = new Map(employees.map(user => [user.id, user]));
  const frozen = closing?.snapshot as { employeeDailyBalances?: Array<{ userId: number; days: AttendanceDay[] }> } | undefined;
  const rows = buildAttendanceEmailRows(employees, records, date).map(row => {
    const employee = employeeMap.get(row.userId)!;
    return enrichAttendanceEmailRow(row, { employee, records, schedule: scheduleForDate(employee, date), profile, holiday,
      requests: requests.filter(request => request.user_id === row.userId), compensations: compensations.filter(leave => leave.user_id === row.userId).map(bankHoursLeaveView),
      payrollSettledMinutes: settlements.filter(settlement => settlement.user_id === row.userId).reduce((sum, settlement) => sum + settlement.minutes, 0),
      frozenDay: frozen?.employeeDailyBalances?.find(item => item.userId === row.userId)?.days.find(day => day.date === date), now: cutoff,
    });
  });
  return { companyName: profile?.trade_name || profile?.legal_name || 'N3xTime', leaderName: leader.name,
    date, cutoffAt: cutoff.toISOString(), rows };
};

const escapeHtml = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;');
const rowNotice = (row: AttendanceEmailRow) => row.observations?.length ? row.observations.join(' · ') : row.recordCount === 0 ? 'Sem marcações de ponto válidas neste dia.'
  : row.unclassifiedCount ? 'Há marcações sem tipo definido; confira o espelho de ponto.' : '';

export const renderDailyAttendanceEmail = (report: DailyAttendanceReport) => {
  const noMarks = report.rows.filter(row => row.recordCount === 0).length;
  const pending = report.rows.reduce((sum, row) => sum + row.pendingCount, 0);
  const unclassified = report.rows.reduce((sum, row) => sum + row.unclassifiedCount, 0);
  const notice = noMarks === report.rows.length ? 'Não houve marcações de ponto válidas na sua equipe neste dia.'
    : `${report.rows.length - noMarks} colaborador(es) com marcações e ${noMarks} sem marcações válidas neste dia.`;
  const notes = [
    'Horários registrados até as 22h30 (horário de Brasília). Campos vazios indicam marcações ausentes.',
    'Marcações rejeitadas não são exibidas. Solicitações de ajuste ainda não aprovadas não substituem marcações.',
    ...(pending ? [`Há ${pending} marcação(ões) aguardando aprovação neste relatório.`] : []),
    ...(unclassified ? [`Há ${unclassified} marcação(ões) sem tipo definido. Consulte o espelho de ponto para conferência.`] : []),
    'O saldo usa a jornada vigente na data e os abonos aprovados. Marcações incompletas ficam a apurar; pontos pendentes geram saldo provisório.',
    'Folga compensatória utiliza saldo do banco de horas; esse débito é identificado como compensação, não como falta.',
    'O XLSX anexo contém os mesmos dados desta tabela. Marcações e ajustes posteriores não alteram este comprovante.',
  ];
  const text = [`Olá, ${report.leaderName}.`, `Ponto diário da equipe — ${displayDate(report.date)} — ${report.companyName}`, '', notice, '',
    headers.join(' | '), ...report.rows.map(row => [row.name, displayDate(row.date), row.entry ?? '—', row.lunchStart ?? '—', row.lunchEnd ?? '—', row.exit ?? '—', formatAttendanceDayBalance(row), rowNotice(row) || '—'].join(' | ')), '', ...notes].join('\n');
  const cellStyle = 'padding:11px 10px;border-bottom:1px solid #e4eae7;text-align:left;white-space:nowrap';
  const html = `<div style="font-family:Arial,sans-serif;color:#27313c;line-height:1.6;max-width:1200px;margin:auto">
    <div style="padding:24px;background:#026666;color:#fff;border-radius:12px 12px 0 0"><p style="margin:0;font-size:12px;letter-spacing:2px">N3XTIME · PONTO DIÁRIO</p><h2 style="margin:8px 0 0">Sua equipe em ${displayDate(report.date)}</h2><p style="margin:4px 0 0">${escapeHtml(report.companyName)}</p></div>
    <div style="padding:24px;border:1px solid #e4eae7"><p>Olá, <strong>${escapeHtml(report.leaderName)}</strong>.</p><p>Confira as marcações dos colaboradores sob sua liderança.</p>
    <p style="padding:12px 16px;background:${noMarks ? '#fff8e8' : '#eff7f3'};border-radius:8px">${escapeHtml(notice)}</p>
    <table style="border-collapse:collapse;width:100%;font-size:13px"><thead><tr style="background:#eff5f2">${headers.map(label => `<th scope="col" style="${cellStyle}">${escapeHtml(label)}</th>`).join('')}</tr></thead>
    <tbody>${report.rows.map(row => `<tr><td style="${cellStyle};white-space:normal"><strong>${escapeHtml(row.name)}</strong></td>${[displayDate(row.date), row.entry ?? '—', row.lunchStart ?? '—', row.lunchEnd ?? '—', row.exit ?? '—'].map(value => `<td style="${cellStyle}">${escapeHtml(value)}</td>`).join('')}<td style="${cellStyle};white-space:normal;min-width:110px;color:${balanceColor(row)};font-weight:bold">${escapeHtml(formatAttendanceDayBalance(row))}</td><td style="${cellStyle};white-space:normal;min-width:220px;font-size:12px;color:#626e7a">${escapeHtml(rowNotice(row) || '—')}</td></tr>`).join('')}</tbody></table>
    <div style="margin-top:20px;color:#626e7a;font-size:12px">${notes.map(note => `<p>${escapeHtml(note)}</p>`).join('')}</div></div></div>`;
  return { subject: `Ponto diário da equipe — ${displayDate(report.date)} — ${report.companyName}`, html, text };
};

export const buildDailyAttendanceXlsx = async (report: DailyAttendanceReport): Promise<Buffer> => {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'N3xTime';
  workbook.title = `Ponto diário — ${displayDate(report.date)}`;
  workbook.subject = report.companyName;
  workbook.description = `Marcações até as 22h30 (America/Sao_Paulo). ${report.rows.filter(row => !row.recordCount).length} colaborador(es) sem marcações válidas. Registros pendentes de aprovação podem estar presentes.`;
  const sheet = workbook.addWorksheet('Ponto diário', {
    views: [{ state: 'frozen', ySplit: 1 }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
    headerFooter: { oddHeader: '&CPonto diário — ' + displayDate(report.date), oddFooter: '&LN3xTime · Horário de Brasília&R&P / &N' },
  });
  sheet.columns = headers.map((header, index) => ({ header, width: index === 0 ? 38 : index === 1 ? 16 : index === 6 ? 28 : index === 7 ? 64 : 20 }));
  sheet.autoFilter = { from: 'A1', to: 'H1' };
  sheet.getRow(1).height = 28;
  sheet.getRow(1).eachCell(cell => {
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF026666' } };
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.alignment = { vertical: 'middle' };
  });
  const excelTime = (value: string | null) => value ? value.split(':').map(Number).reduce((hours, minutes) => hours * 60 + minutes) / 1440 : null;
  for (const row of report.rows) {
    const observations = rowNotice(row);
    const line = sheet.addRow([row.name, new Date(`${row.date}T00:00:00Z`), excelTime(row.entry), excelTime(row.lunchStart), excelTime(row.lunchEnd), excelTime(row.exit), formatAttendanceDayBalance(row), observations || null]);
    line.height = Math.max(28, Math.ceil(observations.length / 60) * 15 + 10, Math.ceil(row.name.length / 36) * 15 + 10, row.balanceProvisional ? 40 : 28);
    line.eachCell({ includeEmpty: true }, cell => { cell.alignment = { vertical: 'middle', wrapText: true }; });
    line.getCell(7).font = { bold: true, color: { argb: 'FF' + balanceColor(row).slice(1).toUpperCase() } };
    line.getCell(2).numFmt = 'dd/mm/yyyy';
    for (let index = 3; index <= 6; index++) line.getCell(index).numFmt = 'hh:mm';
    if (rowNotice(row)) {
      line.getCell(1).note = rowNotice(row);
      line.eachCell({ includeEmpty: true }, cell => { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF8E8' } }; });
    }
  }
  sheet.pageSetup.printTitlesRow = '1:1';
  return Buffer.from(await workbook.xlsx.writeBuffer());
};
