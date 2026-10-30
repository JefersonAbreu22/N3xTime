import { createPortal } from 'react-dom';
import { ArrowDown, ArrowUp, CalendarDays, Check, Clock3, ExternalLink, FileCheck2, X } from 'lucide-react';
import { formatMinutes, methodLabel, recordTypeLabel, requestStatusLabel, requestTypeLabel } from '../dashboardUtils';
import { analyzeRows, compactDate, dayStyles, getDaySignal, signedMinutes, type OccurrenceIndex } from './analyticsModel';
import { BalanceEvolution } from './AnalyticsCharts';
import { bankHoursLeaveObservation } from '../../../utils/bankHoursLeave';

type Person = ReturnType<typeof analyzeRows>[number];
export default function AnalyticsDrawer({ person, date, today, occurrences, startDate, endDate, onDate, onClose }: {
  person: Person; date: string | null; today: string; occurrences: OccurrenceIndex;
  startDate: string; endDate: string;
  onDate: (date: string) => void; onClose: () => void;
}) {
  const row = person.row;
  const day = row.allDailyViews.find(day => day.date === date) ?? row.allDailyViews[row.allDailyViews.length - 1];
  const documents = occurrences.get(`${row.userId}:${day?.date}`) ?? [];
  const signal = day ? getDaySignal(day, documents, today) : null;
  return createPortal(<dialog className="an-drawer" ref={node => { if (node && !node.open) node.showModal(); }} onClose={onClose} aria-labelledby="an-person-title">
    <div className="an-drawer-heading"><span className="an-eyebrow">Análise individual</span><button type="button" className="an-icon-button" aria-label="Fechar análise individual" autoFocus onClick={event => event.currentTarget.closest('dialog')?.close()}><X size={20} /></button></div>
    <div className="an-drawer-body">
      <div className="an-person-hero"><span className="an-avatar">{row.name.split(' ').filter(Boolean).slice(0, 2).map(part => part[0]).join('')}</span><div><h2 id="an-person-title">{row.name}</h2><p>{row.departmentName || 'Sem setor'} · {row.registrationNumber || 'Sem matrícula'}</p><small>Liderança: {row.managerName || 'Não informada'}</small></div></div>
      <div className="an-person-balance"><div><span>Saldo no período</span><strong className={row.bankHours.balanceMinutesTotal < 0 ? 'an-text-red' : 'an-text-teal'}>{signedMinutes(row.bankHours.balanceMinutesTotal)}</strong></div><Clock3 size={25} /></div>
      <div className="an-person-stats"><div><span>Trabalhadas</span><strong>{formatMinutes(row.bankHours.workedMinutesTotal)}</strong></div><div><span>Jornadas completas</span><strong>{person.complete}<small> / {person.eligible} dias encerrados</small></strong></div><div><span>Sem marcação</span><strong>{person.missing}<small> dias para conferir</small></strong></div><div><span>Quitado em folha</span><strong>{formatMinutes(row.bankHours.payrollSettledMinutesTotal ?? 0)}</strong></div></div>
      <section className="an-drawer-section"><h3>Evolução do saldo</h3><BalanceEvolution rows={[row]} today={today} /></section>
      <section className="an-drawer-section">
        <div className="an-section-title"><h3><CalendarDays size={16} /> Entenda o dia</h3><label className="an-sr-only" htmlFor="an-detail-date">Dia da análise individual</label><select id="an-detail-date" value={day?.date ?? ''} onChange={event => onDate(event.target.value)}>{row.allDailyViews.filter(day => day.date).map(day => <option key={day.date} value={day.date}>{compactDate(day.date!)}</option>)}</select></div>
        {day && signal ? <>
          <div className="an-day-banner" style={{ color: signal.tone === 'neutral' ? '#6c7b75' : dayStyles[signal.tone].color, background: dayStyles[signal.tone].soft }}><span className="an-status-dot" style={{ background: dayStyles[signal.tone].color }} />{signal.label}{signal.pending > 0 && <small> · Solicitação pendente</small>}</div>
          <div className="an-day-stats"><div><span>Trabalhado</span><strong>{formatMinutes(day.workedMinutes)}</strong></div><div><span>Previsto</span><strong>{formatMinutes(day.expectedMinutes ?? 0)}</strong></div><div><span>Saldo</span><strong>{signedMinutes(day.balanceMinutes)}</strong></div></div>
          {(day.payrollSettledMinutes ?? 0) > 0 && <p className="an-settlement"><FileCheck2 size={15} /> {formatMinutes(day.payrollSettledMinutes!)} quitadas em folha. A ausência permanece no histórico.</p>}
          {day.compensations?.length ? <p className="mt-3 rounded-lg border border-[#dbe6e2] bg-[#f6f9f7] p-3 text-xs leading-6 text-[#365e52]">{bankHoursLeaveObservation(day)}</p> : null}
          <div className="an-timeline">{day.timeline?.length ? day.timeline.map(record => <div key={record.id}><span className="an-timeline-icon">{record.recordType === 'entry' ? <ArrowDown size={14} /> : record.recordType === 'exit' ? <ArrowUp size={14} /> : <Clock3 size={14} />}</span><div><strong>{recordTypeLabel(record.recordType)}</strong><small>{methodLabel(record.method)}</small></div><b>{record.timeLabel || new Date(record.recordTime).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</b></div>) : <p className="an-footnote">Nenhuma marcação registrada neste dia.</p>}</div>
          {documents.map(document => <article className="an-document" key={document.id}><div><FileCheck2 size={16} /><strong>{requestTypeLabel(document.requestType)}</strong><span>{requestStatusLabel(document.status)}</span></div>{document.absenceStartTime && <small>{document.absenceStartTime} às {document.absenceEndTime}</small>}<p>{document.reason}</p></article>)}
        </> : <p className="an-footnote">Sem detalhe diário no período.</p>}
      </section>
      <div className="an-drawer-note"><Check size={15} /><p>Os indicadores ajudam a conferir o ponto. Ausências autorizadas e dias ainda em andamento têm tratamento próprio.</p></div>
    </div>
    <div className="an-drawer-footer"><span>Mesmo colaborador e período nos Relatórios.</span><a className="an-button" href={`/dashboard/reports/timesheet?${new URLSearchParams({ userId: String(row.userId), startDate, endDate })}`}>Ver espelho <ExternalLink size={14} /></a></div>
  </dialog>, document.body);
}
