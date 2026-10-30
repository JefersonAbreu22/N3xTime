import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, CalendarDays, CheckCheck, ChevronRight, Clock3, Home, Info, RefreshCw, Search, Settings2, Users } from 'lucide-react';
import { useAuthStore } from '../../stores/authStore';
import { remoteWorkApi } from '../../services/remoteWorkApi';
import { analyticsToday } from '../../components/dashboard/analytics/analyticsModel';
import RemoteWorkPolicyForm from '../../components/dashboard/remote-work/RemoteWorkPolicyForm';
import RemoteWorkSessionView from '../../components/dashboard/remote-work/RemoteWorkSessionView';
import { remoteClockLabels, remoteConfirmationProgress, remoteDate, remoteTime, remoteWorkError, remoteReviewLabels } from '../../components/dashboard/remote-work/remoteWorkUtils';
import RemoteClockInModal from '../../components/dashboard/RemoteClockInModal';
import RemoteWorkNotificationSettings from '../../components/dashboard/remote-work/RemoteWorkNotificationSettings';
import '../../components/dashboard/remote-work/remote-work.css';

export default function RemoteWorkPage() {
  const auth = useAuthStore();
  const location = useLocation();
  const navigate = useNavigate();
  const today = analyticsToday();
  const canTeam = auth.user?.role === 'admin' || auth.user?.role === 'manager' && auth.user.leadership_permissions?.includes('view_time_records');
  const canReview = auth.user?.role === 'admin' || auth.user?.role === 'manager' && auth.user.leadership_permissions?.includes('approve_requests');
  const [tab, setTab] = useState<'mine' | 'team' | 'policy'>(() => new URLSearchParams(location.search).get('view') === 'mine' || auth.user?.role === 'employee' ? 'mine' : 'team');
  const view = tab === 'team' && !canTeam ? 'mine' : tab;
  const requestedDate = new URLSearchParams(location.search).get('date');
  const [date, setDate] = useState(requestedDate && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) && requestedDate <= today ? requestedDate : today);
  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [clockOpen, setClockOpen] = useState(false);
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const requestedView = params.get('view');
    if (requestedView === 'mine' || requestedView === 'team' || requestedView === 'policy' && auth.user?.role === 'admin') setTab(requestedView);
    const requested = params.get('date');
    if (requested && /^\d{4}-\d{2}-\d{2}$/.test(requested) && requested <= today) setDate(requested);
  }, [location.search, today, auth.user?.role]);
  const changeView = (next: 'mine' | 'team' | 'policy') => {
    setTab(next); setSelectedId(null);
    const params = new URLSearchParams(location.search); params.set('view', next);
    navigate({ pathname: location.pathname, search: params.toString(), hash: '' }, { replace: true });
  };
  const changeDate = (next: string) => {
    setDate(next);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(next) || next > today) return;
    const params = new URLSearchParams(location.search); params.set('view', 'mine'); params.set('date', next);
    navigate({ pathname: location.pathname, search: params.toString(), hash: '' }, { replace: true });
  };
  const companyId = auth.user?.company?.id;
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= today;
  const policy = useQuery({ queryKey: ['remote-work', companyId, 'policy'], queryFn: remoteWorkApi.policy });
  const mine = useQuery({ queryKey: ['remote-work', companyId, 'mine', date], queryFn: () => remoteWorkApi.mine(date), enabled: view === 'mine' && validDate, refetchInterval: 30_000 });
  const ownSessionId = mine.data?.session?.id;
  const sessionDate = mine.data?.session?.work_date;
  useEffect(() => {
    if (view !== 'mine' || !ownSessionId || sessionDate !== date || (requestedDate && requestedDate !== date) || !/^#remote-[\w-]+$/.test(location.hash)) return;
    const frame = requestAnimationFrame(() => {
      const target = document.getElementById(location.hash.slice(1));
      const content = target?.closest<HTMLElement>('.dashboard-content');
      if (!target || !content) return;
      // Scroll only the dashboard, without moving horizontal ancestors or opening a mobile keyboard.
      content.scrollTo({ top: content.scrollTop + target.getBoundingClientRect().top - content.getBoundingClientRect().top - 16, left: 0, behavior: 'instant' });
    });
    return () => cancelAnimationFrame(frame);
  }, [location.hash, location.key, ownSessionId, sessionDate, date, requestedDate, view]);
  const validRange = /^\d{4}-\d{2}-\d{2}$/.test(startDate) && /^\d{4}-\d{2}-\d{2}$/.test(endDate) && startDate <= endDate && new Date(endDate).getTime() - new Date(startDate).getTime() <= 30 * 86_400_000;
  const team = useQuery({ queryKey: ['remote-work', companyId, 'team', startDate, endDate], queryFn: () => remoteWorkApi.team(startDate, endDate), enabled: view === 'team' && Boolean(canTeam) && validRange, refetchInterval: 60_000 });
  const rows = (team.data?.data ?? []).filter(session => session.worker_name.toLocaleLowerCase('pt-BR').includes(search.toLocaleLowerCase('pt-BR')) && (filter === 'all' || filter === 'clarification' && session.review_state === 'clarification_requested' || filter === 'reviewed' && session.review_state === 'reviewed' || filter === 'pending' && session.review_state !== 'reviewed'));
  const selected = team.data?.data.find(session => session.id === selectedId);
  const refresh = () => { if (view === 'mine' && validDate) void mine.refetch(); if (view === 'team' && canTeam && validRange) void team.refetch(); void policy.refetch(); };
  const teamSessions = team.data?.data ?? [];
  const teamMetrics = [
    { label: 'Jornadas no período', value: teamSessions.length, filter: 'all' },
    { label: 'A conferir', value: teamSessions.filter(session => session.review_state !== 'reviewed').length, filter: 'pending' },
    { label: 'Com esclarecimento', value: teamSessions.filter(session => session.review_state === 'clarification_requested').length, filter: 'clarification' },
    { label: 'Conferidas', value: teamSessions.filter(session => session.review_state === 'reviewed').length, filter: 'reviewed' },
  ];
  const loading = policy.isLoading || (view === 'mine' ? mine.isFetching : view === 'team' && team.isFetching);
  return <div className="remote-work-page">
    <section className="rw-heading">
      <div><p className="rw-company">{auth.user?.company?.name}</p><h2>Acompanhamento remoto</h2><p>Planejamento, confirmações e entregas de cada jornada.</p></div>
      <div className="rw-policy-summary"><span className={`rw-policy-state ${policy.data?.enabled ? 'is-enabled' : ''}`}><i />{policy.isLoading ? 'Carregando regras' : policy.isError ? 'Regras indisponíveis' : policy.data?.enabled ? 'Acompanhamento ativo' : 'Acompanhamento desativado'}</span>{policy.data?.enabled && <small><span className="block">Confirmações a cada {policy.data.interval_minutes} min</span><span className="block">{policy.data.response_minutes} min para responder</span></small>}</div>
    </section>

    <div className="rw-navigation"><nav aria-label="Visões da jornada remota">
      <button type="button" aria-pressed={view === 'mine'} onClick={() => changeView('mine')}><Home size={16} />Minha jornada</button>
      {canTeam && <button type="button" aria-pressed={view === 'team'} onClick={() => changeView('team')}><Users size={16} />Equipe</button>}
      {auth.user?.role === 'admin' && <button type="button" aria-pressed={view === 'policy'} onClick={() => changeView('policy')}><Settings2 size={16} />Regras da empresa</button>}
    </nav><button type="button" className="rw-refresh" onClick={refresh} disabled={Boolean(loading)}><RefreshCw size={15} className={loading ? 'rw-spin' : ''} /><span>Atualizar</span></button></div>

    {policy.isError ? <div className="rw-message is-error" role="alert">{remoteWorkError(policy.error)}</div> : view === 'policy' && policy.data ? <RemoteWorkPolicyForm key={JSON.stringify(policy.data)} policy={policy.data} /> : view === 'mine' ? <>
      <div className="rw-date-toolbar"><label><CalendarDays size={16} /><span>Dia da jornada</span><input type="date" className="input-field" value={date} max={today} onChange={event => changeDate(event.target.value)} /></label>{auth.user?.remote_clock_in_enabled && <button className="btn-primary" type="button" onClick={() => setClockOpen(true)}><Clock3 size={16} />Registrar ponto remoto</button>}</div>
      {(mine.data?.requirement.required || mine.data?.session) && policy.data && <RemoteWorkNotificationSettings policy={policy.data} />}
      {!validDate ? <p role="alert" className="rw-message is-warning">Selecione uma data válida até hoje.</p> : mine.isLoading ? <div className="rw-message" role="status">Carregando sua jornada…</div> : mine.isError ? <div role="alert" className="rw-message is-error">{remoteWorkError(mine.error)}</div> : mine.data?.session ? <RemoteWorkSessionView key={mine.data.session.id} session={mine.data.session} owner canReview={false} /> : <section className="rw-empty"><Home size={28} /><h3>{mine.data?.requirement.reason === 'exempt' ? 'Detalhamento dispensado para você' : !policy.data?.enabled ? 'Acompanhamento desativado' : 'Nenhuma jornada nesta data'}</h3><p>{mine.data?.requirement.reason === 'exempt' ? 'Registre seu ponto remoto normalmente. Você não precisa informar planejamento, confirmações ou entregas nas novas jornadas.' : !policy.data?.enabled ? 'O administrador pode ativar o acompanhamento em Regras da empresa. Você pode continuar usando o ponto remoto.' : `Após registrar a entrada remota, o planejamento e as confirmações de ${remoteDate(date)} aparecerão aqui.`}</p></section>}
      {!!mine.data?.recent.length && <section className="rw-recent"><h3>Jornadas recentes</h3><div>{mine.data.recent.map(session => <button type="button" key={session.id} aria-pressed={session.work_date === date} onClick={() => changeDate(session.work_date)}>{remoteDate(session.work_date)}{session.review_state === 'clarification_requested' && <span title="Esclarecimento solicitado" className="rw-attention-dot" />}</button>)}</div></section>}
    </> : view === 'team' ? <>
      <div className="rw-filters max-[480px]:!grid-cols-1"><label>Data inicial<input type="date" className="input-field" value={startDate} onChange={event => { setStartDate(event.target.value); setSelectedId(null); }} /></label><label>Data final<input type="date" className="input-field" value={endDate} onChange={event => { setEndDate(event.target.value); setSelectedId(null); }} /></label><label>Conferência<select className="input-field" value={filter} onChange={event => setFilter(event.target.value)}><option value="all">Todas as jornadas</option><option value="pending">A conferir</option><option value="clarification">Esclarecimento solicitado</option><option value="reviewed">Conferidas</option></select></label><label>Buscar colaborador<span className="rw-search"><Search size={16} /><input className="input-field" placeholder="Nome do colaborador" value={search} onChange={event => setSearch(event.target.value)} /></span></label></div>
      {!validRange ? <p role="alert" className="rw-message is-warning">Selecione um intervalo válido de até 31 dias.</p> : team.isLoading ? <div role="status" className="rw-message">Carregando jornadas da equipe…</div> : team.isError ? <div role="alert" className="rw-message is-error">{remoteWorkError(team.error)}</div> : selected ? <><button className="rw-back" type="button" onClick={() => setSelectedId(null)}><ArrowLeft size={16} />Voltar para a equipe</button><RemoteWorkSessionView key={selected.id} session={selected} owner={selected.user_id === auth.user?.id} canReview={Boolean(canReview && selected.can_review)} /></> : <>
        <section className="rw-team-metrics" aria-label="Resumo das jornadas">{teamMetrics.map(metric => <button type="button" key={metric.filter} onClick={() => setFilter(metric.filter)} aria-pressed={filter === metric.filter}><span>{metric.label}</span><strong>{metric.value}</strong></button>)}</section>
        <section className="rw-team-list"><div className="rw-section-heading"><div><h3>Jornadas da equipe</h3><p>Selecione um colaborador para conferir os registros.</p></div><span>{rows.length} {rows.length === 1 ? 'jornada' : 'jornadas'}</span></div>
          {rows.length ? <><div className="rw-team-columns" aria-hidden="true"><span>Colaborador / jornada</span><span>Confirmações</span><span>Conferência e entregas</span><span /></div>{rows.map(session => <button type="button" key={session.id} className="rw-team-row" onClick={() => setSelectedId(session.id)}><span className="rw-team-person"><span className="rw-avatar">{session.worker_name.split(' ').filter(Boolean).slice(0, 2).map(name => name[0]).join('')}</span><span><strong>{session.worker_name}</strong><small>{remoteDate(session.work_date)} · {remoteTime(session.started_at)}{session.ended_at ? ` – ${remoteTime(session.ended_at)}` : ` · ${remoteClockLabels[session.clock_state]}`}</small></span></span><span className="rw-team-checks"><span><CheckCheck size={14} />{session.counts.answered}/{remoteConfirmationProgress(session).required} no prazo</span><small className={session.counts.missing + session.counts.late ? 'rw-warning-text' : ''}>{session.counts.missing + session.counts.late} fora do prazo</small></span><span><span className={`rw-review-status is-${session.review_state}`}>{remoteReviewLabels[session.review_state]}</span><small>{session.submitted_at ? 'Entregas registradas' : 'Sem entregas informadas'}</small></span><ChevronRight size={17} /></button>)}</> : <div className="rw-empty"><Users size={28} /><h3>Nenhuma jornada encontrada</h3><p>{policy.data?.enabled ? 'Experimente outro período ou ajuste os filtros.' : 'Ative o acompanhamento em Regras da empresa para registrar as próximas jornadas remotas.'}</p></div>}
          {team.data?.truncated && <p className="rw-message is-warning">Há mais resultados. Reduza o período para conferir todas as jornadas.</p>}
        </section>
      </>}
    </> : <div className="rw-message" role="status">Carregando regras…</div>}

    <details className="rw-help"><summary><Info size={15} />Como funcionam os lembretes e a conferência</summary><p>Os avisos na área de trabalho dependem da autorização do navegador e do N3xTime aberto, inclusive minimizado. As confirmações são respondidas no sistema. Reuniões, leitura e falhas de conexão podem explicar uma resposta ausente; a gestão avalia o contexto.</p></details>
    <RemoteClockInModal isOpen={clockOpen} onClose={() => setClockOpen(false)} />
  </div>;
}
