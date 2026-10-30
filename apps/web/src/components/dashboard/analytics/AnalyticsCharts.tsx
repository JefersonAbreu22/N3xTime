import { useEffect, useId, useRef, useState } from 'react';
import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import { buildBalanceSeries, compactDate, signedMinutes, type AttendanceRow } from './analyticsModel';

export function BalanceEvolution({ rows, today }: { rows: AttendanceRow[]; today: string }) {
  const id = useId().replace(/:/g, '');
  const chartRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(760);
  const points = buildBalanceSeries(rows, today);
  useEffect(() => {
    const element = chartRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(280, Math.round(entry.contentRect.width))));
    observer.observe(element);
    return () => observer.disconnect();
  }, [points.length]);
  if (!points.length) return <div className="an-empty">Sem saldos diários para este período.</div>;
  const height = 220;
  const left = 66;
  const top = 18;
  const bottom = 184;
  const values = points.map(point => point.cumulative);
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const spread = Math.max(max - min, 60);
  const x = (index: number) => left + index / Math.max(points.length - 1, 1) * (width - left - 22);
  const y = (value: number) => top + (max - value) / spread * (bottom - top);
  const line = points.map((point, index) => `${index ? 'L' : 'M'}${x(index)},${y(point.cumulative)}`).join(' ');
  const area = `${line} L${x(points.length - 1)},${y(0)} L${x(0)},${y(0)} Z`;
  const last = points[points.length - 1];
  const color = last.cumulative < 0 ? '#ac4444' : '#117c72';
  const labels = [...new Set([0, Math.floor((points.length - 1) / 2), points.length - 1])];
  return <div ref={chartRef} className="an-evolution">
    <div className="an-evolution-total"><strong style={{ color }}>{signedMinutes(last.cumulative)}</strong><span>acumulados no período selecionado</span></div>
    <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Evolução do saldo no período: ${signedMinutes(last.cumulative)}`}>
      <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={color} stopOpacity="0.18" /><stop offset="100%" stopColor={color} stopOpacity="0.01" /></linearGradient></defs>
      {[0, 0.5, 1].map(ratio => {
        const value = max - ratio * spread;
        return <g key={ratio}><line x1={left} x2={width - 20} y1={y(value)} y2={y(value)} stroke="#e9efed" strokeDasharray="4 5" /><text x={left - 12} y={y(value) + 4} textAnchor="end" fill="#8b9994" fontSize="11">{Math.round(value / 60).toLocaleString('pt-BR')}h</text></g>;
      })}
      <path d={area} fill={`url(#${id})`} /><path d={line} fill="none" stroke={color} strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
      {points.map((point, index) => <circle key={point.date} cx={x(index)} cy={y(point.cumulative)} r={index === points.length - 1 ? 5 : 3} fill={color} stroke="white" strokeWidth="1.5"><title>{`${compactDate(point.date)} · Dia: ${signedMinutes(point.balance)} · Acumulado: ${signedMinutes(point.cumulative)}`}</title></circle>)}
      {labels.map(index => <text key={index} x={x(index)} y={height - 10} textAnchor={index === 0 ? 'start' : index === points.length - 1 ? 'end' : 'middle'} fill="#87938e" fontSize="11">{compactDate(points[index].date)}</text>)}
    </svg>
    <p className="an-footnote">Soma diária dos saldos, incluindo as quitações em folha. O acumulado começa em zero no início do filtro.</p>
  </div>;
}

export function BalanceBars({ rows, mode, onSelect }: { rows: AttendanceRow[]; mode: 'balance' | 'overtime' | 'deficit'; onSelect: (id: number) => void }) {
  const valueOf = (row: AttendanceRow) => mode === 'overtime' ? row.bankHours.overtimeMinutes : mode === 'deficit' ? -row.bankHours.deficitMinutes : row.bankHours.balanceMinutesTotal;
  const max = Math.max(60, ...rows.map(row => Math.abs(valueOf(row))));
  return <div className="an-balance-list">
    <div className="an-balance-axis"><span>Colaborador</span><span>Débito <span>0</span> Crédito</span><span>Horas</span></div>
    {rows.map(row => {
      const value = valueOf(row);
      return <button type="button" className="an-balance-row" key={row.userId} onClick={() => onSelect(row.userId)} aria-label={`Analisar ${row.name}: ${signedMinutes(value)}`}>
        <span className="an-person-label"><strong>{row.name}</strong><small>{row.departmentName || 'Sem setor'}</small></span>
        <span className="an-bar-track"><span className="an-bar-zero" /><span className={`an-bar ${value < 0 ? 'is-negative' : 'is-positive'}`} style={{ width: `${Math.max(Math.abs(value) / max * 48, value ? 0.5 : 0)}%`, left: value < 0 ? `${50 - Math.abs(value) / max * 48}%` : '50%' }} />{!value && <span className="an-bar-dot" />}</span>
        <strong className={value < 0 ? 'an-text-red' : value > 0 ? 'an-text-teal' : 'an-muted'}>{signedMinutes(value)}{value < 0 ? <ArrowDownRight size={13} /> : value > 0 ? <ArrowUpRight size={13} /> : null}</strong>
      </button>;
    })}
  </div>;
}
