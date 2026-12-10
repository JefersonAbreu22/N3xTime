import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import { sequelize } from '../config/database.js';
import type { TimeRecord } from '../models/TimeRecord.js';
import type { EmployeeRequest } from '../models/EmployeeRequest.js';
import { User } from '../models/User.js';
import { WorkSchedule } from '../models/WorkSchedule.js';
import { dateOnlySchema } from '../validation/dateOnly.js';
import { attendanceCutoff, attendanceDate, buildAttendanceEmailRows, buildDailyAttendanceXlsx, enrichAttendanceEmailRow, renderDailyAttendanceEmail, type DailyAttendanceReport } from '../services/DailyAttendanceReportService.js';
import { createSmtpTransport, getSmtpConfiguration, getSmtpErrorDetails } from '../services/SmtpService.js';

const flag = (name: string) => {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
};

const main = async () => {
  const previewOnly = process.argv.includes('--preview');
  const yesterday = new Date(`${attendanceDate()}T12:00:00Z`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const input = z.object({
    to: z.string().trim().email('Informe o destinatário com --to email@exemplo.com.').optional(),
    date: dateOnlySchema,
    leader: z.string().trim().min(1).max(100),
  }).parse({ to: flag('--to'), date: flag('--date') ?? yesterday.toISOString().slice(0, 10), leader: flag('--leader') ?? 'Líder de demonstração' });
  if (!previewOnly && !input.to) throw new Error('Informe --to email@exemplo.com para enviar ou --preview para gerar somente a prévia.');

  // Demonstration data stays in memory: no users, roles or time records are persisted.
  const people: Array<{ id: number; name: string; times: Array<string | null>; requestType?: EmployeeRequest['request_type'] }> = [
    { id: 1, name: 'Ana Silva (teste)', times: ['08:00', '12:00', '13:00', '18:00'] },
    { id: 2, name: 'Bruno Costa (teste)', times: ['08:00', '12:00', '13:00', '16:00'] },
    { id: 3, name: 'Carla Souza (teste)', times: ['08:00', '12:00', '13:00', '17:30'] },
    { id: 4, name: 'Diego Lima (teste)', times: [null, null, null, null] },
    { id: 5, name: 'Eduardo Alves (teste)', times: [null, null, null, null], requestType: 'external_work' },
    { id: 6, name: 'Fernanda Dias (teste)', times: [null, null, null, null], requestType: 'day_off' },
    { id: 7, name: 'Gabriela Martins (teste)', times: [null, null, null, null], requestType: 'vacation' },
    { id: 8, name: 'Helena Ribeiro (teste)', times: [null, null, null, null], requestType: 'medical_certificate' },
    { id: 9, name: 'Igor Santos (teste)', times: [null, null, null, null], requestType: 'declaration' },
    { id: 10, name: 'Lucas Costa (teste)', times: [null, '12:00', '13:00', '17:00'] },
  ];
  const types = ['entry', 'lunch_start', 'lunch_end', 'exit'] as const;
  let id = 0;
  const records = people.flatMap(person => person.times.flatMap((time, index) => time ? [{
    id: ++id, user_id: person.id, record_type: types[index], record_time: new Date(`${input.date}T${time}:00-03:00`),
    status: person.id === 3 && index === 3 ? 'pending_approval' as const : 'valid' as const,
  } satisfies Pick<TimeRecord, 'id' | 'user_id' | 'record_type' | 'record_time' | 'status'>] : []));
  const report: DailyAttendanceReport = {
    companyName: 'N3xTime — Setor de Tecnologia (DEMONSTRAÇÃO)',
    leaderName: `${input.leader} (líder de demonstração)`, date: input.date, cutoffAt: attendanceCutoff(input.date).toISOString(),
    rows: buildAttendanceEmailRows(people, records, input.date).map(row => {
      const person = people.find(item => item.id === row.userId)!;
      return enrichAttendanceEmailRow(row, {
        employee: User.build({ id: person.id, name: person.name, status: 'active' }), records,
        schedule: WorkSchedule.build({ entry_time: '08:00', exit_time: '17:00', lunch_duration: 60, work_days: [1, 2, 3, 4, 5] }),
        requests: person.requestType ? [{ request_type: person.requestType, status: 'approved', absence_start_time: null, absence_end_time: null }] : [],
      });
    }),
  };
  const email = renderDailyAttendanceEmail(report);
  const demoNotice = 'TESTE — colaboradores e marcações fictícios. Nenhum ponto foi inserido no banco de dados.';
  const html = `<div style="font-family:Arial,sans-serif;max-width:1000px;margin:0 auto 16px;padding:16px;box-sizing:border-box;background:#fff8e8;color:#80551d;border:1px solid #efdbb3;border-radius:8px"><strong>${demoNotice}</strong></div>${email.html}`;
  const xlsx = await buildDailyAttendanceXlsx(report);

  // Check the actual attachment before attempting the authorized SMTP delivery.
  const check = new ExcelJS.Workbook();
  await check.xlsx.load(xlsx as unknown as ExcelJS.Buffer);
  const sheet = check.getWorksheet('Ponto diário')!;
  assert.equal(sheet.rowCount, people.length + 1);
  assert.equal(sheet.columnCount, 8);
  assert.equal(sheet.getCell('G2').value, 'Extra +01h00');
  assert.equal(sheet.getCell('G3').value, 'Déficit -01h00');
  assert.equal(sheet.getCell('A5').value, 'Diego Lima (teste)');
  assert.equal(sheet.getCell('C5').value, null);
  assert.equal((sheet.getCell('B2').value as Date).toISOString().slice(0, 10), input.date);

  const directory = fileURLToPath(new URL('../../../../.cache/daily-attendance-demo/', import.meta.url));
  await fs.mkdir(directory, { recursive: true });
  const filename = `comprovante-teste-${input.date}.xlsx`;
  await fs.writeFile(path.join(directory, filename), xlsx);
  await fs.writeFile(path.join(directory, `comprovante-teste-${input.date}.html`), html, 'utf8');
  if (previewOnly) {
    console.log(JSON.stringify({ previewOnly, reportDate: input.date, employees: people.length, attachment: path.join(directory, filename) }, null, 2));
    return;
  }

  const smtp = getSmtpConfiguration();
  const transport = createSmtpTransport(smtp);
  try {
    const sent = await transport.sendMail({
      from: smtp.from, to: { name: input.leader, address: input.to },
      subject: `[TESTE] ${email.subject}`, html, text: `${demoNotice}\n\n${email.text}`,
      attachments: [{ filename, content: xlsx, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }],
    });
    const accepted = sent.accepted?.some(address => String(address).toLowerCase() === input.to.toLowerCase());
    if (!accepted) throw new Error('O servidor SMTP não aceitou o destinatário.');
    const receipt = { recipient: input.to, reportDate: input.date, employees: report.rows.length, punches: records.length,
      withoutPunches: report.rows.filter(row => !row.recordCount).length, messageId: sent.messageId, smtpResponse: sent.response,
      accepted: sent.accepted, sentAt: new Date().toISOString(), attachment: path.join(directory, filename) };
    await fs.writeFile(path.join(directory, `envio-teste-${input.date}.json`), JSON.stringify(receipt, null, 2), 'utf8');
    console.log(JSON.stringify(receipt, null, 2));
  } finally {
    transport.close();
  }
};

try { await main(); }
catch (error) {
  const details = error instanceof z.ZodError ? { message: error.issues[0]?.message, code: 'INVALID_ARGUMENTS' } : getSmtpErrorDetails(error);
  console.error(JSON.stringify({ success: false, ...details }));
  process.exitCode = 1;
} finally { await sequelize.close(); }
