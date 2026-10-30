import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyzeRows, analyticsRangeStart, analyticsToday, buildAttendanceTrends, buildBalanceSeries, csvCell, formatTrendMinutes, getDaySignal, indexOccurrences, type AttendanceRow, type DailyView, type Occurrence } from '../src/components/dashboard/analytics/analyticsModel';

const today = '2026-10-20';

test('períodos usam o dia em São Paulo, inclusive após a virada em UTC', () => {
  assert.equal(analyticsToday(new Date('2026-10-21T01:00:00Z')), '2026-10-20');
  assert.equal(analyticsRangeStart('month', '2026-11-01'), '2026-11-01');
  assert.equal(analyticsRangeStart('30', today), '2026-09-21');
  assert.equal(analyticsRangeStart('90', today), '2026-07-23');
});
const day = (overrides: Partial<DailyView> = {}): DailyView => ({ date: '2026-10-19', status: 'absent', entryTime: null, lunchStartTime: null, lunchEndTime: null, exitTime: null, workedMinutes: 0, expectedMinutes: 480, balanceMinutes: -480, recordCount: 0, timeline: [], ...overrides });
const occurrence = (overrides: Partial<Occurrence> = {}): Occurrence => ({ id: 1, userId: 1, userName: 'Teste', registrationNumber: null, departmentName: 'Setor', requestType: 'declaration', status: 'pending', targetDate: '2026-10-19', absenceStartTime: '08:00', absenceEndTime: '10:00', reason: 'Declaração', attachmentName: null, attachmentUrl: null, adminComment: null, reviewedAt: null, reviewedByName: null, ...overrides });
const row = (days: DailyView[]): AttendanceRow => ({ userId: 1, name: 'Teste', departmentName: 'Setor', allDailyViews: days, pendingApprovals: 0, bankHours: { dailyBalances: days.map(value => ({ ...value, date: value.date! })) } } as AttendanceRow);

test('hoje e datas futuras não viram faltas nem entram na base de jornadas encerradas', () => {
  assert.equal(getDaySignal(day({ date: today }), [], today).tone, 'ongoing');
  assert.equal(getDaySignal(day({ date: today }), [], today).analyzable, false);
  assert.equal(getDaySignal(day({ date: '2026-10-21' }), [], today).tone, 'neutral');
  assert.equal(getDaySignal(day({ date: '2026-10-21' }), [], today).analyzable, false);
  assert.equal(getDaySignal(day(), [], today).tone, 'missing');
});

test('aprovações integrais, declarações parciais, pendências e rejeições mantêm significados distintos', () => {
  const pending = occurrence();
  assert.equal(getDaySignal(day(), [pending], today).tone, 'missing');
  assert.equal(getDaySignal(day(), [pending], today).pending, 1);
  assert.equal(getDaySignal(day(), [occurrence({ status: 'rejected' })], today).tone, 'missing');
  assert.equal(getDaySignal(day(), [occurrence({ status: 'approved' })], today).analyzable, true);
  const full = occurrence({ status: 'approved', requestType: 'medical_certificate' });
  assert.equal(getDaySignal(day(), [pending, full], today).tone, 'authorized');
  assert.equal(getDaySignal(day(), [full], today).analyzable, false);
  assert.equal(indexOccurrences([pending, full]).get('1:2026-10-19')?.length, 2);
});

test('quitação em folha preserva a falta e a identifica sem repetir ocorrência para conferir', () => {
  const settled = day({ payrollSettledMinutes: 480, balanceMinutes: 0 });
  const signal = getDaySignal(settled, [], today);
  assert.equal(signal.tone, 'settled');
  const person = analyzeRows([row([settled])], new Map(), today)[0];
  assert.equal(person.missing, 0);
  assert.equal(person.complete, 0);
  assert.equal(person.regularity, 0);
  assert.equal(getDaySignal(day({ payrollSettledMinutes: 240, balanceMinutes: -240 }), [], today).label, 'Falta parcialmente quitada em folha');
  assert.equal(analyzeRows([row([day({ payrollSettledMinutes: 240, balanceMinutes: -240 })])], new Map(), today)[0].missing, 1);
});

test('setor sem dias elegíveis não recebe nota máxima; jornada completa pode ter déficit', () => {
  assert.equal(analyzeRows([row([day({ expectedMinutes: 0 })])], new Map(), today)[0].regularity, null);
  const complete = day({ status: 'complete', workedMinutes: 450, balanceMinutes: -30, recordCount: 4 });
  assert.equal(getDaySignal(complete, [], today).tone, 'deficit');
  assert.equal(analyzeRows([row([complete])], new Map(), today)[0].regularity, 100);
});

test('evolução agrega os dias em ordem e usa o saldo efetivo, sem criar pontos futuros', () => {
  const a = row([day({ date: '2026-10-19', balanceMinutes: -240 }), day({ date: '2026-10-18', balanceMinutes: 60 })]);
  const b = row([day({ date: '2026-10-19', balanceMinutes: 100 }), day({ date: '2026-10-21', balanceMinutes: -480 })]);
  assert.deepEqual(buildBalanceSeries([a, b], today), [{ date: '2026-10-18', balance: 60, cumulative: 60 }, { date: '2026-10-19', balance: -140, cumulative: -80 }]);
});

test('CSV preserva valores numéricos e impede execução de fórmulas em campos de texto', () => {
  assert.equal(csvCell(-480), '"-480"');
  assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(csvCell('Pessoa; Teste'), '"Pessoa; Teste"');
});

const trendDays = (balances: number[]) => balances.map((balance, index) => day({ date: `2026-10-${String(index + 1).padStart(2, '0')}`, status: balance <= -480 ? 'absent' : 'complete', recordCount: balance <= -480 ? 0 : 4, workedMinutes: Math.max(0, 480 + balance), balanceMinutes: balance, rawBalanceMinutes: balance }));
const trendFromDays = (days: DailyView[], documents: Occurrence[] = []) => buildAttendanceTrends(analyzeRows([row(days)], indexOccurrences(documents), today));

test('tendência compara médias cronológicas, sem confundir melhora com saldo total positivo', () => {
  const days = trendDays([-60, -60, -15, -15]);
  const result = trendFromDays([days[3], days[0], days[2], days[1]]);
  assert.equal(result.improving.length, 1);
  assert.equal(result.worsening.length, 0);
  assert.equal(result.improving[0].change, 45);
  assert.deepEqual(result.improving[0].first, { count: 2, start: '2026-10-01', end: '2026-10-02', average: -60 });
  assert.deepEqual(result.improving[0].second, { count: 2, start: '2026-10-03', end: '2026-10-04', average: -15 });
  // Continua com débito nos quatro dias, mas perde menos minutos na segunda metade.
  const worsening = trendFromDays(trendDays([60, 60, 15, 15])).worsening[0];
  assert.equal(worsening.change, -45, 'Um saldo ainda positivo pode estar piorando.');
});

test('limiar de 15 minutos é inclusivo e usa o valor exato antes de arredondar a exibição', () => {
  for (const [balances, direction, change] of [
    [[0, 0, 15, 15], 'improving', 15],
    [[0, 0, -15, -15], 'worsening', -15],
    [[0, 0, 14, 15], 'stable', 14.5],
    [[0, 0, -14, -15], 'stable', -14.5],
    [[30, -30, 15, -15], 'stable', 0],
  ] as const) {
    const result = trendFromDays(trendDays([...balances]));
    assert.equal(result.comparable[0].direction, direction);
    assert.equal(result.comparable[0].change, change);
    assert.equal(result.improving.length + result.worsening.length, direction === 'stable' ? 0 : 1);
  }
});

test('quantidade ímpar usa médias de cada metade; amostras menores que quatro dias ficam sem classificação', () => {
  const result = trendFromDays(trendDays([-30, -30, -30, 0, 0]));
  assert.equal(result.improving[0].first.count, 3);
  assert.equal(result.improving[0].second.count, 2);
  assert.equal(result.improving[0].change, 30);
  for (const balances of [[], [-60], [-60, 0], [-60, 0, 120]]) {
    const short = trendFromDays(trendDays(balances));
    assert.equal(short.insufficient, 1);
    assert.equal(short.comparable.length, 0);
    assert.equal(short.improving.length + short.worsening.length, 0);
  }
});

test('hoje completo ou em andamento, futuro e dias sem jornada não distorcem as duas médias', () => {
  const base = trendDays([-30, -30, 0, 0]);
  const extra = [
    day({ date: today, status: 'complete', expectedMinutes: 480, balanceMinutes: 4000, recordCount: 4 }),
    day({ date: '2026-10-21', expectedMinutes: 480, balanceMinutes: -4000 }),
    day({ date: '2026-10-05', expectedMinutes: 0, balanceMinutes: -4000 }),
  ];
  assert.equal(trendFromDays([...base, ...extra]).improving[0].change, 30);
  extra[0] = day({ date: today, status: 'in_progress', balanceMinutes: -4000, recordCount: 1 });
  assert.equal(trendFromDays([...base, ...extra]).improving[0].change, 30);
  assert.equal(trendFromDays([...base.slice(0, 3), ...extra]).comparable.length, 0, 'Essas datas não completam o mínimo de quatro dias.');
});

test('ausências integrais aprovadas e feriados pagos ficam fora; declarações parciais e pedidos pendentes não escondem dias', () => {
  const base = trendDays([-60, -60, 0, 0]);
  const paid = day({ date: '2026-10-05', holidayType: 'paid', balanceMinutes: -480 });
  const leave = day({ date: '2026-10-06', balanceMinutes: -480 });
  const approved = occurrence({ targetDate: '2026-10-06', requestType: 'medical_certificate', status: 'approved' });
  assert.equal(trendFromDays([...base, paid, leave], [approved]).improving[0].change, 60);
  const partial = occurrence({ targetDate: '2026-10-04', requestType: 'declaration', status: 'approved' });
  assert.equal(trendFromDays(base, [partial]).comparable[0].second.count, 2);
  for (const status of ['pending', 'rejected'] as const) {
    const pending = occurrence({ ...approved, status });
    assert.equal(trendFromDays([...base, leave], [pending]).comparable[0].second.average, -240);
  }
  const fullDeclaration = occurrence({ targetDate: '2026-10-04', status: 'approved', absenceStartTime: null, absenceEndTime: null });
  assert.equal(trendFromDays(base, [fullDeclaration]).comparable.length, 0);
});

test('falta sem marcação e marcação incompleta passada entram com o déficit efetivamente apurado', () => {
  const days = trendDays([0, 0, -480, -360]);
  days[3] = { ...days[3], status: 'in_progress', recordCount: 1, workedMinutes: 120 };
  const result = trendFromDays(days);
  assert.equal(result.worsening[0].change, -420);
  assert.equal(result.worsening[0].second.count, 2);
});

test('quitação integral ou parcial em folha não cria melhora: tendência usa saldo original, com fallback compatível', () => {
  const base = trendDays([-480, -480, -480, -480]);
  for (const withRaw of [true, false]) {
    const settled = base.map((item, index) => ({ ...item, rawBalanceMinutes: withRaw ? -480 : undefined, balanceMinutes: index < 2 ? -480 : index === 2 ? -240 : 0, payrollSettledMinutes: index < 2 ? 0 : index === 2 ? 240 : 480 }));
    const result = trendFromDays(settled);
    assert.equal(result.comparable[0].first.average, -480);
    assert.equal(result.comparable[0].second.average, -480);
    assert.equal(result.comparable[0].direction, 'stable');
    assert.equal(result.improving.length, 0);
  }
  const zero = trendDays([0, 0, 0, 0]);
  zero[3] = { ...zero[3], rawBalanceMinutes: 0, balanceMinutes: 200 };
  assert.equal(trendFromDays(zero).comparable[0].change, 0, 'Saldo original igual a zero não pode ser ignorado por falsidade.');
});

test('minutos inválidos não contaminam médias nem produzem classificação sem amostra suficiente', () => {
  const result = trendFromDays(trendDays([-60, -60, 0, 0, NaN, Infinity]));
  assert.equal(result.improving[0].change, 60);
  assert.equal(trendFromDays(trendDays([0, 0, NaN, Infinity])).comparable.length, 0);
});

test('rankings ordenam pela variação, resolvem empates por nome e respeitam somente as pessoas recebidas', () => {
  const data = [
    { userId: 1, name: 'Zuleica', values: [0, 0, 30, 30] },
    { userId: 2, name: 'Ana', values: [0, 0, 30, 30] },
    { userId: 3, name: 'Beatriz', values: [0, 0, 60, 60] },
    { userId: 4, name: 'Carlos', values: [0, 0, -30, -30] },
    { userId: 5, name: 'Daniel', values: [0, 0, -60, -60] },
  ].map(item => ({ ...row(trendDays(item.values)), userId: item.userId, name: item.name }));
  const people = analyzeRows(data, new Map(), today);
  const result = buildAttendanceTrends(people);
  assert.deepEqual(result.improving.map(item => item.person.row.name), ['Beatriz', 'Ana', 'Zuleica']);
  assert.deepEqual(result.worsening.map(item => item.person.row.name), ['Daniel', 'Carlos']);
  assert.deepEqual(buildAttendanceTrends(people.filter(person => person.row.userId === 2)).improving.map(item => item.person.row.userId), [2]);
  assert.deepEqual(buildAttendanceTrends([]).comparable, []);
});

test('exibição preserva frações das médias, sinal negativo, zero e virada de hora', () => {
  assert.equal(formatTrendMinutes(-7.5), '−0h 07,5min');
  assert.equal(formatTrendMinutes(7.5), '+0h 07,5min');
  assert.equal(formatTrendMinutes(15), '+0h 15min');
  assert.equal(formatTrendMinutes(71.25), '+1h 11,25min');
  assert.equal(formatTrendMinutes(-71.25), '−1h 11,25min');
  assert.equal(formatTrendMinutes(59.999), '+1h 00min');
  assert.equal(formatTrendMinutes(-0), '0h 00min');
});
