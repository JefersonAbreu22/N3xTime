import { useMemo, useState } from 'react';
import { Download, ExternalLink, TrendingDown, TrendingUp } from 'lucide-react';
import { formatMinutes } from '../dashboardUtils';
import { analyzeRows, buildAttendanceTrends, compactDate, csvCell, formatTrendMinutes, signedMinutes, type AttendanceRow } from './analyticsModel';
import { BalanceEvolution } from './AnalyticsCharts';

type Person = ReturnType<typeof analyzeRows>[number];
type Mode = 'balance' | 'overtime' | 'deficit';
const modeLabels: Record<Mode, string> = { balance: 'Saldo líquido', overtime: 'Horas extras', deficit: 'Déficit' };
const modeValue = (row: AttendanceRow, mode: Mode) => mode === 'overtime' ? row.bankHours.overtimeMinutes : mode === 'deficit' ? -row.bankHours.deficitMinutes : row.bankHours.balanceMinutesTotal;

function DivergingChart({ rows, mode, selectedId, onSelect }: { rows: AttendanceRow[]; mode: Mode; selectedId: number; onSelect: (id: number) => void }) {
  const width = Math.max(760, 84 + rows.length * 94);
  const zero = 170;
  const extent = 120;
  const maximum = Math.ceil(Math.max(60, ...rows.map(row => Math.abs(modeValue(row, mode)))) / 60) * 60;
  return <div className="an-diverging-scroll" tabIndex={0} role="region" aria-label="Gráfico de saldo por colaborador">
    <svg viewBox={`0 0 ${width} 390`} style={{ minWidth: width }} role="group" aria-label={`${modeLabels[mode]} por colaborador. Selecione uma barra para ver a evolução individual.`}>
      {[1, .5, 0, -.5, -1].map(ratio => <g key={ratio}><line x1={62} x2={width - 18} y1={zero - ratio * extent} y2={zero - ratio * extent} stroke={ratio ? '#e2e6e9' : '#919ba4'} strokeDasharray={ratio ? '4 5' : undefined} /><text x={52} y={zero - ratio * extent + 4} textAnchor="end" fontSize={11} fill="#626e7a">{(maximum * ratio / 60).toLocaleString('pt-BR')}h</text></g>)}
      {rows.map((row, index) => {
        const value = modeValue(row, mode);
        const barHeight = Math.abs(value) / maximum * extent;
        const x = 80 + index * 94;
        const y = value >= 0 ? zero - barHeight : zero;
        const selected = row.userId === selectedId;
        const color = value > 0 ? '#117c72' : value < 0 ? '#ac4444' : '#929ba4';
        const names = row.name.split(' ').filter(Boolean);
        const name = names.length > 2 ? `${names[0]} ${names[names.length - 1]}` : row.name;
        return <g className="an-diverging-person" key={row.userId} role="button" tabIndex={0} aria-pressed={selected} aria-label={`${row.name}: ${signedMinutes(value)}`} onClick={() => onSelect(row.userId)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(row.userId); } }}>
          <title>{`${row.name} · ${row.departmentName || 'Sem setor'} · ${signedMinutes(value)}`}</title>
          <rect className="an-diverging-selection" x={x - 15} y={25} width={80} height={335} rx={6} fill={selected ? '#eef6f3' : 'transparent'} stroke={selected ? '#b6d6cc' : 'transparent'} />
          <rect x={x} y={value === 0 ? zero - 2 : y} width={50} height={value === 0 ? 4 : Math.max(3, barHeight)} rx={5} fill={color} />
          <text x={x + 25} y={value >= 0 ? y - 9 : y + barHeight + 16} textAnchor="middle" fontSize={11} fontWeight={600} fill={color}>{signedMinutes(value)}</text>
          <foreignObject x={x - 16} y={320} width={82} height={48}><div className="an-diverging-name">{name}</div></foreignObject>
        </g>;
      })}
      <text x={20} y={20} fontSize={10} fill="#626e7a">HORAS</text>
      <text x={width / 2} y={382} textAnchor="middle" fontSize={10} fill="#626e7a">COLABORADORES</text>
    </svg>
  </div>;
}

export default function AnalyticsTrends({ people, today, startDate, endDate, onOpen }: { people: Person[]; today: string; startDate: string; endDate: string; onOpen: (id: number) => void }) {
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [mode, setMode] = useState<Mode>('balance');
  const selected = people.find(person => person.row.userId === selectedId) ?? people[0];
  const rows = useMemo(() => people.map(person => person.row), [people]);
  const trends = useMemo(() => buildAttendanceTrends(people), [people]);
  const improving = trends.improving.slice(0, 5);
  const worsening = trends.worsening.slice(0, 5);
  const credit = [...people].filter(person => person.row.bankHours.balanceMinutesTotal > 0).sort((a, b) => b.row.bankHours.balanceMinutesTotal - a.row.bankHours.balanceMinutesTotal).slice(0, 5);
  const debt = [...people].filter(person => person.row.bankHours.balanceMinutesTotal < 0).sort((a, b) => a.row.bankHours.balanceMinutesTotal - b.row.bankHours.balanceMinutesTotal).slice(0, 5);
  const exportChart = () => {
    const content = [['Colaborador', 'Setor', `${modeLabels[mode]} (min)`].map(csvCell).join(';'), ...rows.map(row => [row.name, row.departmentName || 'Sem setor', modeValue(row, mode)].map(csvCell).join(';'))].join('\r\n');
    const url = URL.createObjectURL(new Blob([`\uFEFF${content}`], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = `tendencias-${mode}-${startDate}-${endDate}.csv`; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  if (!selected) return null;
  const rank = (items: Person[], positive: boolean) => <div className="an-trend-ranking"><h4>{positive ? 'Maiores créditos' : 'Maiores débitos'}</h4>{items.length ? items.map((person, index) => <button type="button" key={person.row.userId} aria-pressed={selected.row.userId === person.row.userId} onClick={() => setSelectedId(person.row.userId)}><span className="an-trend-position">{index + 1}</span><span>{person.row.name}</span><strong className={positive ? 'an-text-teal' : 'an-text-red'}>{signedMinutes(person.row.bankHours.balanceMinutesTotal)}</strong></button>) : <p className="an-trend-empty">Nenhum saldo {positive ? 'positivo' : 'negativo'} nesta visão.</p>}</div>;

  return <div className="an-trends">
    <div className="an-trend-pair">{([{ title: 'Quem está melhorando', items: improving, icon: TrendingUp, positive: true }, { title: 'Quem está piorando', items: worsening, icon: TrendingDown, positive: false }]).map(group => <section className="an-trend-card" key={group.title}>
      <div className="an-trend-card-heading"><h2>{group.title}</h2><group.icon size={19} className={group.positive ? 'an-text-teal' : 'an-text-red'} /></div>
      <p className="an-trend-description">{group.positive ? 'Aumento de pelo menos 15 minutos na média do saldo diário.' : 'Queda de pelo menos 15 minutos na média do saldo diário.'}</p>
      <div className={`an-trend-changes ${group.positive ? 'is-positive' : 'is-negative'}`}>{group.items.length ? group.items.map(item => <button type="button" key={item.person.row.userId} title={`${compactDate(item.first.start)} a ${compactDate(item.first.end)}: ${item.first.count} dias; ${compactDate(item.second.start)} a ${compactDate(item.second.end)}: ${item.second.count} dias`} aria-pressed={selected.row.userId === item.person.row.userId} onClick={() => setSelectedId(item.person.row.userId)}><span>{item.person.row.name}<small className="an-trend-comparison">Média: {formatTrendMinutes(item.first.average)}/dia → {formatTrendMinutes(item.second.average)}/dia</small></span><strong>{formatTrendMinutes(item.change)}/dia</strong></button>) : <p className="an-trend-empty">{trends.comparable.length ? 'Nenhum colaborador com essa variação no período.' : 'Sem base suficiente: são necessários pelo menos 4 dias válidos encerrados com jornada prevista.'}</p>}</div>
    </section>)}</div>
    <p className="an-trend-method">{trends.comparable.length} de {people.length} colaboradores com base suficiente. Compara a primeira e a segunda metade dos dias encerrados com jornada prevista, com pelo menos 4 dias por colaborador. Dias em andamento, ausências integrais autorizadas e feriados remunerados ficam fora da comparação. Quitações em folha não são tratadas como melhora da jornada.</p>

    <section className="an-trend-card an-trend-chart"><div className="an-trend-chart-heading"><div><h2>Saldo por colaborador</h2><p>Selecione uma barra para acompanhar a evolução individual abaixo.</p></div><div className="an-trend-chart-actions"><div className="an-segmented" aria-label="Indicador do gráfico">{(['balance', 'overtime', 'deficit'] as Mode[]).map(value => <button type="button" key={value} aria-pressed={mode === value} onClick={() => setMode(value)}>{modeLabels[value]}</button>)}</div><button type="button" className="an-button" onClick={exportChart}><Download size={14} />Exportar CSV</button></div></div><DivergingChart rows={rows} mode={mode} selectedId={selected.row.userId} onSelect={setSelectedId} /></section>

    <div className="an-trend-detail-grid">
      <section className="an-trend-card"><div className="an-trend-card-heading"><div><h2>{selected.row.name}</h2><p>{selected.row.departmentName || 'Sem setor'} · {selected.row.managerName || 'Liderança não informada'}</p></div><strong className={selected.row.bankHours.balanceMinutesTotal < 0 ? 'an-text-red' : 'an-text-teal'}>{signedMinutes(selected.row.bankHours.balanceMinutesTotal)}</strong></div>
        <label className="an-trend-select">Colaborador<select value={selected.row.userId} onChange={event => setSelectedId(Number(event.target.value))}>{people.map(person => <option key={person.row.userId} value={person.row.userId}>{person.row.name}</option>)}</select></label>
        <BalanceEvolution key={selected.row.userId} rows={[selected.row]} today={today} />
        <div className="an-trend-person-stats">{[['Trabalhadas', formatMinutes(selected.row.bankHours.workedMinutesTotal)], ['Previstas', formatMinutes(selected.row.bankHours.expectedMinutesTotal)], ['Jornadas completas', `${selected.complete} / ${selected.eligible}`], ['Dias sem marcação', String(selected.missing)]].map(([label, value]) => <div key={label}><span>{label}</span><strong>{value}</strong></div>)}</div>
        <button type="button" className="an-button" onClick={() => onOpen(selected.row.userId)}>Ver detalhes da jornada <ExternalLink size={14} /></button>
      </section>
      <section className="an-trend-card"><div className="an-trend-card-heading"><div><h2>Maiores créditos e débitos</h2><p>Saldos dentro do período e dos filtros selecionados.</p></div></div>{rank(credit, true)}{rank(debt, false)}</section>
    </div>
  </div>;
}
