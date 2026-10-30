import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Activity, ArrowDownRight, ArrowRight, ArrowUpRight, BarChart3, Building2, CalendarDays, ChartNoAxesCombined, CheckCheck, ChevronRight, CircleAlert, Clock3, Download, Filter, Grid2X2, Info, RefreshCw, RotateCcw, Search, TrendingUp, Users, X } from 'lucide-react';
import { useAuthStore } from '../../stores/authStore';
import { departmentsApi } from '../../services/departmentsApi';
import { reportsApi } from '../../services/reportsApi';
import { formatMinutes } from '../../components/dashboard/dashboardUtils';
import { analyzeRows, analyticsRangeStart, analyticsToday, compactDate, csvCell, indexOccurrences, signedMinutes, type AttendanceRow } from '../../components/dashboard/analytics/analyticsModel';
import { BalanceBars, BalanceEvolution } from '../../components/dashboard/analytics/AnalyticsCharts';
import AnalyticsDrawer from '../../components/dashboard/analytics/AnalyticsDrawer';
import AnalyticsJourneyGrid from '../../components/dashboard/analytics/AnalyticsJourneyGrid';
import AnalyticsTrends from '../../components/dashboard/analytics/AnalyticsTrends';
import '../../components/dashboard/analytics/analytics.css';

type View = 'overview' | 'rhythm' | 'balance' | 'trends';
type Status = 'all' | 'negative' | 'positive' | 'neutral' | 'attention';
type Sort = 'attention' | 'balance_asc' | 'balance_desc' | 'name';
const EMPTY: AttendanceRow[] = [];
const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR');

export default function AnalyticsPage() {
  const auth = useAuthStore();
  const today = analyticsToday();
  const [startDate, setStartDate] = useState(analyticsRangeStart('month', today));
  const [endDate, setEndDate] = useState(today);
  const [departmentId, setDepartmentId] = useState('');
  const [userId, setUserId] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<Status>('all');
  const [sort, setSort] = useState<Sort>('attention');
  const [view, setView] = useState<View>('overview');
  const [mode, setMode] = useState<'balance' | 'overtime' | 'deficit'>('balance');
  const [moreFilters, setMoreFilters] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [selection, setSelection] = useState<{ userId: number; date: string | null } | null>(null);
  const validDates = Boolean(/^\d{4}-\d{2}-\d{2}$/.test(startDate) && /^\d{4}-\d{2}-\d{2}$/.test(endDate) && startDate <= endDate);
  const enabled = Boolean(auth.token && auth.user?.role !== 'employee' && validDates);
  const companyId = auth.user?.company?.id;
  const departments = useQuery({ queryKey: ['analytics', companyId, 'departments'], queryFn: async () => (await departmentsApi.list()).data, enabled: Boolean(auth.token && auth.user?.role !== 'employee') });
  const attendance = useQuery({ queryKey: ['analytics', companyId, 'attendance', startDate, endDate, departmentId], queryFn: async () => (await reportsApi.attendance({ startDate, endDate, departmentId: departmentId ? Number(departmentId) : undefined })).data, enabled });
  const summary = useQuery({ queryKey: ['analytics', companyId, 'summary', startDate, endDate, departmentId], queryFn: async () => (await reportsApi.hrSummary({ startDate, endDate, departmentId: departmentId ? Number(departmentId) : undefined })).data, enabled });
  const baseRows = attendance.data ?? EMPTY;
  const occurrences = useMemo(() => indexOccurrences(summary.data?.absenceDocuments ?? []), [summary.data?.absenceDocuments]);
  const people = useMemo(() => analyzeRows(baseRows, occurrences, today), [baseRows, occurrences, today]);
  const filtered = useMemo(() => people.filter(person => {
    const row = person.row;
    return (!userId || row.userId === Number(userId)) && (!search.trim() || normalize(`${row.name} ${row.departmentName}`).includes(normalize(search.trim()))) && (
      status === 'all' || status === 'attention' && person.missing + person.incomplete + person.pending > 0 || status === 'negative' && row.bankHours.balanceMinutesTotal < 0 || status === 'positive' && row.bankHours.balanceMinutesTotal > 0 || status === 'neutral' && row.bankHours.balanceMinutesTotal === 0
    );
  }).sort((a, b) => sort === 'name' ? a.row.name.localeCompare(b.row.name, 'pt-BR') : sort === 'balance_asc' ? a.row.bankHours.balanceMinutesTotal - b.row.bankHours.balanceMinutesTotal : sort === 'balance_desc' ? b.row.bankHours.balanceMinutesTotal - a.row.bankHours.balanceMinutesTotal : (b.missing + b.incomplete + b.pending) - (a.missing + a.incomplete + a.pending) || a.row.name.localeCompare(b.row.name, 'pt-BR')), [people, userId, search, status, sort]);
  const rows = useMemo(() => filtered.map(person => person.row), [filtered]);
  const totals = useMemo(() => filtered.reduce((total, person) => {
    const bank = person.row.bankHours;
    return { balance: total.balance + bank.balanceMinutesTotal, credit: total.credit + Math.max(0, bank.balanceMinutesTotal), debt: total.debt + Math.max(0, -bank.balanceMinutesTotal), worked: total.worked + bank.workedMinutesTotal, expected: total.expected + bank.expectedMinutesTotal,
      eligible: total.eligible + person.eligible, complete: total.complete + person.complete, missing: total.missing + person.missing, incomplete: total.incomplete + person.incomplete, pending: total.pending + person.pending,
      attention: total.attention + Number(person.missing + person.incomplete + person.pending > 0), settled: total.settled + (bank.payrollSettledMinutesTotal ?? 0) };
  }, { balance: 0, credit: 0, debt: 0, worked: 0, expected: 0, eligible: 0, complete: 0, missing: 0, incomplete: 0, pending: 0, attention: 0, settled: 0 }), [filtered]);
  const regularity = totals.eligible ? Math.round(totals.complete / totals.eligible * 100) : null;
  const priorities = [...filtered].filter(person => person.missing + person.incomplete + person.pending > 0).sort((a, b) => (b.pending + b.missing + b.incomplete) - (a.pending + a.missing + a.incomplete)).slice(0, 5);
  const sectors = useMemo(() => {
    const groups = new Map<string, { name: string; people: number; complete: number; eligible: number; balance: number }>();
    for (const person of filtered) {
      const name = person.row.departmentName || 'Sem setor';
      const group = groups.get(name) ?? { name, people: 0, complete: 0, eligible: 0, balance: 0 };
      group.people++; group.complete += person.complete; group.eligible += person.eligible; group.balance += person.row.bankHours.balanceMinutesTotal; groups.set(name, group);
    }
    return [...groups.values()].map(group => ({ ...group, rate: group.eligible ? Math.round(group.complete / group.eligible * 100) : null })).sort((a, b) => (a.rate ?? 101) - (b.rate ?? 101));
  }, [filtered]);
  const selected = filtered.find(person => person.row.userId === selection?.userId);
  const dates = [...new Set(rows.flatMap(row => row.allDailyViews.map(day => day.date).filter((date): date is string => Boolean(date))))].sort();
  const loading = attendance.isLoading || summary.isLoading;
  const failed = attendance.isError || summary.isError;
  const dataReady = validDates && !loading && !failed;
  const canReview = auth.user?.role === 'admin' || auth.user?.role === 'manager' && (!auth.user.leadership_permissions || auth.user.leadership_permissions.includes('approve_requests'));
  const openPerson = (id: number, date?: string) => {
    const person = filtered.find(person => person.row.userId === id);
    const suggested = person?.days.find(day => day.tone === 'missing' || day.tone === 'incomplete')?.day.date;
    setSelection({ userId: id, date: date ?? suggested ?? person?.days.filter(day => day.day.date! <= today).slice(-1)[0]?.day.date ?? null });
  };
  const preset = (value: 'month' | '30' | '90') => { setStartDate(analyticsRangeStart(value, today)); setEndDate(today); setSelection(null); };
  const reset = () => { preset('month'); setDepartmentId(''); setUserId(''); setSearch(''); setStatus('all'); setSort('attention'); setShowAll(false); };
  const retry = () => { void attendance.refetch(); void summary.refetch(); void departments.refetch(); };
  const exportCsv = () => {
    const header = ['Colaborador', 'Setor', 'Trabalhadas (min)', 'Previstas (min)', 'Saldo (min)', 'Quitado em folha (min)', 'Dias sem marcação', 'Dias incompletos', 'Pendências'];
    const content = [header.map(csvCell).join(';'), ...filtered.map(person => [person.row.name, person.row.departmentName, person.row.bankHours.workedMinutesTotal, person.row.bankHours.expectedMinutesTotal, person.row.bankHours.balanceMinutesTotal, person.row.bankHours.payrollSettledMinutesTotal ?? 0, person.missing, person.incomplete, person.pending].map(csvCell).join(';'))].join('\r\n');
    const url = URL.createObjectURL(new Blob([`\uFEFF${content}`], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = `analises-${startDate}-${endDate}.csv`; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  if (auth.user?.role === 'employee') return null;

  return <div className={`analytics ${view === 'rhythm' ? 'is-journeys' : ''}`}>
    <section className="an-heading" aria-label="Resumo da análise">
      <div><p className="an-company">{auth.user?.company?.name || 'Sua empresa'}</p><h2>Análise de jornadas</h2><p>Confira ocorrências e acompanhe o banco de horas da equipe.</p><div className="an-period"><CalendarDays size={14} />{validDates ? `${compactDate(startDate)} a ${compactDate(endDate)} de ${endDate.slice(0, 4)}` : 'Selecione um período'}<span>·</span>{dataReady ? `${rows.length} colaboradores` : 'Aguardando dados'}</div></div>
      <div className="an-summary"><span>Saldo líquido do período</span><strong className={totals.balance < 0 ? 'an-text-red' : 'an-text-teal'}>{dataReady ? signedMinutes(totals.balance) : '—'}</strong><div><span>Créditos <b>{dataReady ? formatMinutes(totals.credit) : '—'}</b></span><span>Débitos <b>{dataReady ? formatMinutes(totals.debt) : '—'}</b></span></div></div>
    </section>

    <section className="an-filters" aria-label="Filtros da análise">
      <div className="an-filter-main"><div className="an-presets" aria-label="Períodos rápidos">{([['month', 'Este mês'], ['30', '30 dias'], ['90', '90 dias']] as const).map(([value, label]) => <button type="button" key={value} aria-pressed={endDate === today && startDate === analyticsRangeStart(value, today)} onClick={() => preset(value)}>{label}</button>)}</div><label className="an-date"><span>De</span><input type="date" aria-label="Data inicial" value={startDate} onChange={event => { setStartDate(event.target.value); setSelection(null); }} /></label><label className="an-date"><span>Até</span><input type="date" aria-label="Data final" value={endDate} onChange={event => { setEndDate(event.target.value); setSelection(null); }} /></label><span className="an-filter-separator" /><label className="an-sector-select"><Building2 size={15} /><select aria-label="Setor" value={departmentId} onChange={event => { setDepartmentId(event.target.value); setUserId(''); setSelection(null); }}><option value="">Todos os setores</option>{departments.data?.map(department => <option key={department.id} value={department.id}>{department.name}</option>)}</select></label><button type="button" className={`an-button an-filter-toggle ${moreFilters || userId || status !== 'all' ? 'is-active' : ''}`} onClick={() => setMoreFilters(!moreFilters)} aria-expanded={moreFilters} aria-controls="an-more-filters"><Filter size={14} />Filtros{(userId || status !== 'all') && <i />}</button><button type="button" className="an-icon-button" aria-label="Limpar filtros" title="Limpar filtros" onClick={reset}><RotateCcw size={16} /></button></div>
      {moreFilters && <div className="an-filter-more" id="an-more-filters"><label>Colaborador<select value={userId} onChange={event => { setUserId(event.target.value); setSelection(null); }}><option value="">Todos os colaboradores</option>{[...baseRows].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')).map(row => <option key={row.userId} value={row.userId}>{row.name}</option>)}</select></label><label>Situação<select value={status} onChange={event => setStatus(event.target.value as Status)}><option value="all">Todos os saldos</option><option value="attention">Com ocorrências para conferir</option><option value="negative">Saldo negativo</option><option value="positive">Saldo positivo</option><option value="neutral">Saldo zerado</option></select></label><label>Ordenar por<select value={sort} onChange={event => setSort(event.target.value as Sort)}><option value="attention">Mais ocorrências</option><option value="balance_asc">Maior débito</option><option value="balance_desc">Maior crédito</option><option value="name">Nome</option></select></label></div>}
      {!validDates && <div className="an-message is-error" role="alert">Informe datas válidas. A data inicial deve ser anterior ou igual à final.</div>}
    </section>

    <div className="an-metrics" aria-busy={loading}>
      <button type="button" onClick={() => { setView('rhythm'); setStatus(status === 'attention' ? 'all' : 'attention'); }} className={`an-metric ${status === 'attention' ? 'is-selected' : ''}`} disabled={!dataReady}><span className="an-metric-top">Pessoas com ocorrências <span className="an-metric-icon is-amber"><CircleAlert size={17} /></span></span><strong>{dataReady ? totals.attention : '—'}<small> / {dataReady ? rows.length : '—'}</small></strong><span>Faltas, marcações incompletas ou pendências <ArrowRight size={13} /></span></button>
      <div className="an-metric"><span className="an-metric-top">Jornadas completas <span className="an-metric-icon"><CheckCheck size={17} /></span></span><strong>{dataReady && regularity !== null ? `${regularity}%` : '—'}</strong><span>{dataReady && totals.eligible ? `${totals.complete} de ${totals.eligible} dias encerrados com jornada` : 'Sem dias encerrados com jornada'}</span></div>
      <div className="an-metric"><span className="an-metric-top">Horas trabalhadas <span className="an-metric-icon"><Clock3 size={17} /></span></span><strong>{dataReady ? formatMinutes(totals.worked) : '—'}</strong><span>{dataReady ? `${formatMinutes(totals.expected)} previstas no período` : 'Carregando a jornada da equipe'}</span></div>
      <button type="button" className={`an-metric ${status === 'negative' ? 'is-selected' : ''}`} onClick={() => { setView('balance'); setStatus(status === 'negative' ? 'all' : 'negative'); setSort('balance_asc'); }} disabled={!dataReady}><span className="an-metric-top">Débito pendente <span className="an-metric-icon is-red"><ArrowDownRight size={17} /></span></span><strong className="an-text-red">{dataReady ? formatMinutes(totals.debt) : '—'}</strong><span>{totals.settled > 0 ? `${formatMinutes(totals.settled)} já quitadas em folha` : 'Soma dos saldos individuais negativos'} <ArrowRight size={13} /></span></button>
    </div>

    <section className="an-workspace">
      <div className="an-workspace-toolbar"><div className="an-tabs" role="tablist" aria-label="Visões da análise">{([{ value: 'overview', label: 'Resumo', icon: ChartNoAxesCombined }, { value: 'rhythm', label: 'Jornadas', icon: Grid2X2 }, { value: 'balance', label: 'Banco de horas', icon: BarChart3 }, { value: 'trends', label: 'Tendências', icon: TrendingUp }] as const).map(tab => <button type="button" role="tab" id={`an-tab-${tab.value}`} aria-controls={`an-panel-${tab.value}`} aria-selected={view === tab.value} tabIndex={view === tab.value ? 0 : -1} key={tab.value} onClick={() => setView(tab.value)} onKeyDown={event => { const views: View[] = ['overview', 'rhythm', 'balance', 'trends']; if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) { event.preventDefault(); const next = event.key === 'Home' ? 0 : event.key === 'End' ? views.length - 1 : (views.indexOf(view) + (event.key === 'ArrowRight' ? 1 : -1) + views.length) % views.length; setView(views[next]); document.getElementById(`an-tab-${views[next]}`)?.focus(); } }}><tab.icon size={16} /><span>{tab.label}</span></button>)}</div><div className="an-workspace-actions"><label className="an-search"><Search size={15} /><input aria-label="Buscar colaborador ou setor" placeholder="Buscar pessoa ou setor" value={search} onChange={event => setSearch(event.target.value)} />{search && <button type="button" aria-label="Limpar busca" onClick={() => setSearch('')}><X size={13} /></button>}</label><button type="button" className="an-icon-button" aria-label="Atualizar análise" title="Atualizar análise" disabled={attendance.isFetching || summary.isFetching || !validDates} onClick={retry}><RefreshCw size={15} className={attendance.isFetching || summary.isFetching ? 'an-spin' : ''} /></button><button type="button" className="an-button" onClick={exportCsv} disabled={!dataReady || !rows.length}><Download size={14} /><span>Exportar</span></button></div></div>
      <div className="an-view-context"><span><span className="an-status-dot" />{dataReady ? `${rows.length} pessoas` : 'Análise do período'}{departmentId && ` · ${departments.data?.find(item => item.id === Number(departmentId))?.name ?? 'Setor selecionado'}`}{status !== 'all' && <button type="button" className="an-filter-chip" onClick={() => setStatus('all')}>{status === 'negative' ? 'Saldo negativo' : status === 'positive' ? 'Saldo positivo' : status === 'neutral' ? 'Saldo zerado' : 'Com ocorrências'}<X size={11} /></button>}</span><span><Info size={12} /> Selecione um colaborador para ver os detalhes</span></div>

      <div role="tabpanel" id={`an-panel-${view}`} aria-labelledby={`an-tab-${view}`} tabIndex={0}>
        {!validDates ? <div className="an-empty"><CalendarDays size={28} /><h3>Defina o período da análise</h3><p>Preencha as datas acima para continuar.</p></div> : loading ? <div className="an-loading" role="status"><div className="an-skeleton" /><div className="an-skeleton" /><div className="an-skeleton" /><span>Carregando dados da equipe…</span></div> : failed ? <div className="an-empty" role="alert"><CircleAlert size={28} /><h3>Não foi possível completar a análise</h3><p>Confira sua conexão e tente novamente.</p><button type="button" className="an-button" onClick={retry}><RefreshCw size={14} />Tentar novamente</button></div> : !rows.length ? <div className="an-empty"><Search size={28} /><h3>Nenhuma pessoa nesta visão</h3><p>Experimente outro setor, nome ou situação.</p><button type="button" className="an-button" onClick={reset}>Limpar filtros</button></div> : <>
          {totals.worked === 0 && totals.eligible > 0 && <div className="an-data-notice"><Info size={16} /><p><strong>Nenhuma hora trabalhada encontrada neste período.</strong> Os débitos refletem as jornadas previstas. Confira as marcações e as ausências antes de interpretar os saldos.</p></div>}
          {view === 'overview' && <div className="an-overview">
            <section className="an-card an-evolution-card"><div className="an-card-heading"><div><h2>Evolução do saldo</h2></div><span className="an-light-badge"><Activity size={13} /> Acumulado</span></div><BalanceEvolution rows={rows} today={today} /></section>
            <section className="an-card an-distribution"><div className="an-card-heading"><div><h2>Situação das jornadas</h2></div></div><div className="an-rhythm-summary"><div className="an-donut" style={{ background: totals.eligible ? `conic-gradient(#117c72 0 ${totals.complete / totals.eligible * 100}%, #d3a14a ${totals.complete / totals.eligible * 100}% ${(totals.complete + totals.incomplete) / totals.eligible * 100}%, #c36868 ${(totals.complete + totals.incomplete) / totals.eligible * 100}% ${(totals.complete + totals.incomplete + totals.missing) / totals.eligible * 100}%, #a5b9c1 0)` : '#e9efed' }}><div><strong>{regularity !== null ? `${regularity}%` : '—'}</strong><span>completas</span></div></div><div className="an-distribution-list">{([['#117c72', 'Completas', totals.complete], ['#d3a14a', 'Incompletas', totals.incomplete], ['#c36868', 'Sem marcação', totals.missing], ['#a5b9c1', 'Outros dias', Math.max(0, totals.eligible - totals.complete - totals.incomplete - totals.missing)]] as const).map(([color, label, count]) => <div key={label}><span><i style={{ background: color }} />{label}</span><strong>{count}</strong></div>)}</div></div><p className="an-footnote">Considera dias encerrados com jornada prevista. Feriados remunerados e ausências autorizadas integrais ficam fora da base. Jornada completa pode ter déficit.</p></section>
            <section className="an-card an-priorities"><div className="an-card-heading"><div><h2>Ocorrências para conferir</h2></div><span className="an-count-badge">{totals.attention} pessoas</span></div>{priorities.length ? <div className="an-priority-list">{priorities.map((person, index) => <button type="button" key={person.row.userId} onClick={() => openPerson(person.row.userId)}><span className="an-rank">{String(index + 1).padStart(2, '0')}</span><span className="an-person-label"><strong>{person.row.name}</strong><small>{person.row.departmentName || 'Sem setor'}</small></span><span className="an-priority-tags">{person.missing > 0 && <span>{person.missing} sem marcação</span>}{person.incomplete > 0 && <span className="is-amber">{person.incomplete} incompletos</span>}{person.pending > 0 && <span className="is-purple">{person.pending} pendentes</span>}</span><ChevronRight size={15} /></button>)}</div> : <div className="an-positive-empty"><CheckCheck size={26} /><h3>Conferência em dia</h3><p>Nenhuma falta sem marcação, jornada incompleta ou pendência encontrada nesta visão.</p></div>}<div className="an-card-footer"><button type="button" onClick={() => { setView('rhythm'); setStatus('attention'); }}>Ver todas as ocorrências <ArrowRight size={14} /></button>{canReview && totals.pending > 0 && <a href="/dashboard/pending">Abrir pendências <ArrowUpRight size={14} /></a>}</div></section>
            <section className="an-card an-departments"><div className="an-card-heading"><div><h2>Conferência por setor</h2></div><Building2 size={19} /></div><div className="an-department-list">{sectors.map(sector => <div key={sector.name}><div><strong>{sector.name}</strong><span>{sector.rate !== null ? `${sector.rate}%` : 'Sem base'}</span></div><div className="an-progress-track"><span style={{ width: `${sector.rate ?? 0}%`, background: sector.rate === null ? '#c8d4cf' : sector.rate < 60 ? '#c88a7b' : '#117c72' }} /></div><small>{sector.people} pessoas · {sector.eligible ? `${sector.complete}/${sector.eligible} dias encerrados` : 'Sem dias encerrados com jornada'}</small></div>)}</div></section>
          </div>}

          {view === 'rhythm' && <AnalyticsJourneyGrid people={filtered} dates={dates} today={today} onSelect={openPerson} />}

          {view === 'trends' && <AnalyticsTrends people={filtered} today={today} startDate={startDate} endDate={endDate} onOpen={openPerson} />}

          {view === 'balance' && <section className="an-balance-panel"><div className="an-panel-heading"><div><h2>Banco de horas por pessoa</h2><p>O saldo considera as quitações em folha registradas no período.</p></div><div className="an-segmented">{([['balance', 'Saldo líquido'], ['overtime', 'Extras'], ['deficit', 'Déficit']] as const).map(([value, label]) => <button type="button" key={value} onClick={() => setMode(value)} aria-pressed={mode === value}>{label}</button>)}</div></div><BalanceBars rows={showAll ? rows : rows.slice(0, 12)} mode={mode} onSelect={openPerson} />{rows.length > 12 && <div className="an-show-more"><button type="button" className="an-button" onClick={() => setShowAll(!showAll)}>{showAll ? 'Mostrar menos' : `Ver todas as ${rows.length} pessoas`} <Users size={14} /></button></div>}<div className="an-balance-totals"><span><ArrowUpRight size={16} />Créditos <strong>{formatMinutes(totals.credit)}</strong></span><span><ArrowDownRight size={16} />Débitos <strong>{formatMinutes(totals.debt)}</strong></span><span><CheckCheck size={16} />Quitado em folha <strong>{formatMinutes(totals.settled)}</strong></span></div></section>}
        </>}
      </div>
      <footer className="an-workspace-footer"><span><Info size={13} /> Os indicadores refletem o período e os filtros selecionados.</span><span>N3xTime <i /> Análises</span></footer>
    </section>
    {selected && selection && <AnalyticsDrawer key={`${companyId}:${selected.row.userId}`} person={selected} date={selection.date} today={today} occurrences={occurrences} startDate={startDate} endDate={endDate} onDate={date => setSelection({ userId: selected.row.userId, date })} onClose={() => setSelection(null)} />}
  </div>;
}
