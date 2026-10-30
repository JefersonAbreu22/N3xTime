import {
  AlertTriangle,
  ArrowUpRight,
  Briefcase,
  Building2,
  CheckCircle2,
  ChevronRight,
  Clock3,
  FileCheck2,
  Home,
  Stethoscope,
  Umbrella,
  UserCheck,
  UserX,
  type LucideIcon,
} from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuthStore } from '../../stores/authStore';
import { reportsApi, type HrSummaryResponse } from '../../services/reportsApi';
import { recordsApi } from '../../services/recordsApi';
import { formatMinutes, methodLabel, monthStartKey, recordTypeLabel, todayKey } from '../../components/dashboard/dashboardUtils';
import RemoteClockInModal from '../../components/dashboard/RemoteClockInModal';
import './hr-overview.css';

type Summary = HrSummaryResponse['data'];
type StatusPerson = NonNullable<Summary['todayWorkforce']>['statuses'][number];
type TodayTimeRecordDepartment = NonNullable<Summary['todayTimeRecords']>[number];
type RadarTone = 'danger' | 'warning' | 'teal' | 'blue' | 'purple' | 'neutral';
type RadarPerson = { id: string | number; name: string; department: string; detail?: string; badge?: string };

const initials = (name: string) =>
  name.split(' ').filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase();

const greeting = () => {
  const hour = new Date().getHours();
  if (hour < 12) return 'Bom dia';
  if (hour < 18) return 'Boa tarde';
  return 'Boa noite';
};

const todayLabel = () => {
  const label = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' }).format(new Date());
  return label.charAt(0).toUpperCase() + label.slice(1);
};

const firstName = (name?: string) => name?.trim().split(' ')[0] || 'RH';
const timeLabel = (value?: string | null) => value
  ? new Date(value).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
  : '—';

const radarStyles: Record<RadarTone, { icon: string; count: string; avatar: string; badge: string }> = {
  danger: { icon: 'bg-[#fbebeb] text-[#b43737]', count: 'text-[#b43737]', avatar: 'border-[#efcece] bg-[#fff5f5] text-[#a33131]', badge: 'bg-[#fbebeb] text-[#a33131]' },
  warning: { icon: 'bg-[#fff5df] text-[#9a6918]', count: 'text-[#9a6918]', avatar: 'border-[#ead8b0] bg-[#fff9ed] text-[#805816]', badge: 'bg-[#fff3d7] text-[#805816]' },
  teal: { icon: 'bg-[#e7f5f3] text-[#026666]', count: 'text-[#026666]', avatar: 'border-[#bddbd7] bg-[#edf8f8] text-[#026666]', badge: 'bg-[#e7f5f3] text-[#026666]' },
  blue: { icon: 'bg-[#eaf3fa] text-[#28658e]', count: 'text-[#28658e]', avatar: 'border-[#c7dceb] bg-[#f1f7fb] text-[#28658e]', badge: 'bg-[#eaf3fa] text-[#28658e]' },
  purple: { icon: 'bg-[#f2ecf8] text-[#74528d]', count: 'text-[#74528d]', avatar: 'border-[#ddcfe8] bg-[#f8f4fb] text-[#74528d]', badge: 'bg-[#f2ecf8] text-[#74528d]' },
  neutral: { icon: 'bg-[#f0eeee] text-[#625d5d]', count: 'text-[#4d4848]', avatar: 'border-[#ddd8d8] bg-[#f7f5f5] text-[#625d5d]', badge: 'bg-[#f0eeee] text-[#625d5d]' },
};

function RadarCard({ title, description, people, icon: Icon, tone, emptyText }: {
  title: string;
  description: string;
  people: RadarPerson[];
  icon: LucideIcon;
  tone: RadarTone;
  emptyText: string;
}) {
  const styles = radarStyles[tone];
  return (
    <section className="surface-panel hr-radar-card flex min-w-0 flex-col overflow-hidden">
      <div className="flex items-start justify-between gap-4 border-b border-[#e7e4e4] p-4 md:p-5">
        <div className="flex min-w-0 items-start gap-3">
          <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${styles.icon}`}><Icon className="h-4 w-4" /></span>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-[#191717]">{title}</h2>
            <p className="hr-card-description">{description}</p>
          </div>
        </div>
        <span className={`hr-radar-count ${styles.count}`}>{people.length}</span>
      </div>
      {people.length ? (
        <div className="max-h-[290px] flex-1 divide-y divide-[#ece9e9] overflow-y-auto">
          {people.map((person) => (
            <div key={person.id} className="hr-radar-person px-4 py-3.5 md:px-5">
              <span className={`hr-avatar flex h-8 w-8 shrink-0 items-center justify-center rounded-full border ${styles.avatar}`}>{initials(person.name)}</span>
              <div className="hr-person-copy min-w-0">
                <div className="hr-person-name">{person.name}</div>
                <div className="hr-person-detail">{person.department}{person.detail ? ` · ${person.detail}` : ''}</div>
              </div>
              {person.badge && <span className={`hr-person-badge rounded-md px-2 py-1 font-medium ${styles.badge}`}>{person.badge}</span>}
            </div>
          ))}
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center px-6 py-8 text-center">
          <div><CheckCircle2 className="mx-auto h-5 w-5 text-[#168077]" /><p className="mt-2 text-xs font-medium text-[#5f7774]">{emptyText}</p></div>
        </div>
      )}
    </section>
  );
}

const timeRecordTone = (recordType: string) => {
  if (recordType === 'entry') return 'border-[#b9d9d5] bg-[#edf8f8] text-[#026666]';
  if (recordType === 'lunch_start') return 'border-[#ead8b0] bg-[#fff8e8] text-[#8b641e]';
  if (recordType === 'lunch_end') return 'border-[#c7dceb] bg-[#f1f7fb] text-[#28658e]';
  if (recordType === 'exit') return 'border-[#ddd8d8] bg-[#f6f4f4] text-[#514c4c]';
  return 'border-[#d9d0e2] bg-[#f5f0f8] text-[#74528d]';
};

const compactRecordTypeLabel = (recordType: string) => {
  if (recordType === 'entry') return 'Entrada';
  if (recordType === 'lunch_start') return 'Almoço';
  if (recordType === 'lunch_end') return 'Retorno';
  if (recordType === 'exit') return 'Saída';
  return 'Auto';
};

function TimeRecordsByDepartment({ departments }: { departments: TodayTimeRecordDepartment[] }) {
  const collaboratorCount = departments.reduce((total, department) => total + department.collaborators.length, 0);
  const recordCount = departments.reduce((total, department) => total + department.collaborators.reduce((subtotal, collaborator) => subtotal + collaborator.records.length, 0), 0);

  return (
    <section className="surface-panel overflow-hidden rounded-2xl">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#e7e4e4] px-4 py-3 md:px-5">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#e7f5f3] text-[#026666]"><Clock3 className="h-4 w-4" /></span>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-[#191717]">Marcações de hoje</h2>
            <p className="hr-card-description">Horários organizados por setor.</p>
          </div>
        </div>
        <div className="hr-record-total"><span className="text-[#191717]">{collaboratorCount}</span> pessoas <span className="mx-1 text-[#c5c0c0]">·</span> <span className="text-[#026666]">{recordCount}</span> marcações</div>
      </div>

      {departments.length ? (
        <div className="max-h-[420px] overflow-y-auto">
          {departments.map((department) => (
            <article key={department.departmentId ?? 'none'} className="border-b border-[#e7e4e4] last:border-b-0">
              <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-[#ece9e9] bg-[#f8fcfc] px-4 py-2 md:px-5">
                <div className="flex min-w-0 items-center gap-2"><Building2 className="h-3.5 w-3.5 shrink-0 text-[#026666]" /><h3 className="hr-department-name">{department.departmentName}</h3></div>
                <span className="hr-department-count shrink-0">{department.collaborators.length} pessoa(s)</span>
              </div>
              <div className="divide-y divide-[#f0eeee]">
                {department.collaborators.map((collaborator) => (
                  <div key={collaborator.userId} className="grid min-w-0 gap-3 px-4 py-3 lg:grid-cols-[minmax(200px,0.8fr)_minmax(0,1.2fr)] lg:items-center md:px-5">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="hr-avatar flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#ddd8d8] bg-[#f6f4f4] text-[#514c4c]">{initials(collaborator.userName)}</span>
                      <div className="min-w-0"><div className="hr-person-name">{collaborator.userName}</div><div className="hr-person-detail">Mat. {collaborator.registrationNumber}</div></div>
                    </div>
                    <div className="flex min-w-0 flex-wrap gap-1.5 lg:justify-end">
                      {collaborator.records.map((record) => (
                        <span key={record.id} className={`hr-record-chip inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 ${timeRecordTone(record.recordType)}`} title={`${recordTypeLabel(record.recordType)} · ${methodLabel(record.method)}`}>
                          <span>{compactRecordTypeLabel(record.recordType)}</span><strong>{timeLabel(record.recordTime)}</strong><span className="hidden opacity-75 2xl:inline">{methodLabel(record.method)}</span>
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </article>
          ))}
        </div>
      ) : <div className="px-6 py-7 text-center text-xs text-[#6e6a6a]">Nenhuma batida registrada hoje.</div>}
    </section>
  );
}

const approvedByType = (statuses: StatusPerson[], requestType: StatusPerson['requestType']) =>
  statuses.filter((person) => person.requestStatus === 'approved' && person.requestType === requestType);

function ManagementOverview({ summary, userName, canManageTeam }: { summary?: Summary; userName?: string; canManageTeam: boolean }) {
  const metrics = summary?.metrics;
  const present = summary?.todayWorkforce?.present ?? [];
  const statuses = summary?.todayWorkforce?.statuses ?? [];
  const missingClockIns = summary?.missingClockIns ?? [];
  const lateArrivals = summary?.lateArrivals ?? [];
  const todayTimeRecords = summary?.todayTimeRecords ?? [];
  const vacations = approvedByType(statuses, 'vacation');
  const medicalLeaves = approvedByType(statuses, 'medical_certificate');
  const externalWorkers = approvedByType(statuses, 'external_work');
  const daysOff = [...approvedByType(statuses, 'day_off'), ...approvedByType(statuses, 'bank_hours_compensation')];
  const declarations = approvedByType(statuses, 'declaration');
  const homeWorkers = present.filter((person) => person.isRemote || person.workType === 'remote');
  const pendingToday = statuses.filter((person) => person.requestStatus === 'pending').length;
  const attentionCount = missingClockIns.length + lateArrivals.length + pendingToday;
  const statusPeople = (items: StatusPerson[], badge: string): RadarPerson[] => items.map((person) => ({
    id: `${person.requestType}-${person.userId}`,
    name: person.userName,
    department: person.departmentName,
    badge,
  }));

  const quickActions = [
    ['/dashboard/pending', 'Resolver pendências', 'Aprovações e registros'],
    ...(canManageTeam ? [['/dashboard/team/restrictions', 'Vínculos e afastamentos', 'Situações e retornos']] : []),
    ['/dashboard/analytics', 'Ir para análises', 'Histórico e indicadores'],
  ];

  return (
    <div className="hr-overview">
      <section className="hr-heading" aria-labelledby="hr-dashboard-title">
        <div>
          <p className="hr-greeting">{greeting()}, {firstName(userName)}.</p>
          <h1 id="hr-dashboard-title">Dashboard de RH</h1>
          <p className="hr-heading-description">Presenças, ausências e pendências da equipe hoje.</p>
          <p className="hr-date">{todayLabel()}</p>
        </div>
        <div className="hr-attention">
          <span>Precisam de atenção</span>
          <div><strong className={attentionCount ? 'text-[#b43737]' : 'text-[#026666]'}>{attentionCount}</strong><span>{attentionCount === 1 ? 'sinal no radar' : 'sinais no radar'}</span></div>
          <p><span className={`h-1.5 w-1.5 shrink-0 rounded-full ${attentionCount ? 'bg-[#b43737]' : 'bg-[#168077]'}`} />Atualização a cada minuto</p>
        </div>
      </section>

      <section className="surface-panel hr-metrics" aria-label="Resumo de hoje">
          {[
            ['Na operação', metrics?.presentToday ?? 0, 'com registro hoje', 'text-[#026666]'],
            ['Sem ponto', missingClockIns.length, 'após o horário', 'text-[#b43737]'],
            ['Atrasados', lateArrivals.length, 'fora da tolerância', 'text-[#9a6918]'],
            ['Para aprovar', metrics?.pendingApprovals ?? 0, 'itens pendentes', 'text-[#74528d]'],
          ].map(([label, value, note, color]) => (
            <div key={String(label)}>
              <span>{label}</span>
              <strong className={String(color)}>{value}</strong>
              <p>{note}</p>
            </div>
          ))}
      </section>

      <nav className={`surface-panel hr-quick-actions grid overflow-hidden ${quickActions.length === 3 ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`} aria-label="Ações rápidas">
        {quickActions.map(([path, title, description], index) => (
          <Link key={path} to={path} className={`group flex items-center justify-between gap-4 px-4 py-3.5 transition-colors hover:bg-[#f6f4f4] ${index < quickActions.length - 1 ? 'border-b border-[#e7e4e4] sm:border-b-0 sm:border-r' : ''}`}>
            <span className="min-w-0"><strong>{title}</strong><small>{description}</small></span>
            <ArrowUpRight className="h-4 w-4 shrink-0 text-[#8a8585] transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5 group-hover:text-[#026666]" />
          </Link>
        ))}
      </nav>

      <TimeRecordsByDepartment departments={todayTimeRecords} />

      <div>
        <div className="hr-section-heading">
          <div><h2>Situação da equipe</h2><p>Presenças, atrasos e afastamentos de hoje.</p></div>
          <span>Somente o dia atual</span>
        </div>
        <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
          <RadarCard title="Sem ponto / possível falta" description="Já passou do horário de entrada e não há registro." icon={UserX} tone="danger" emptyText="Ninguém sem ponto neste momento." people={missingClockIns.map((person) => ({ id: person.userId, name: person.userName, department: person.departmentName, detail: `entrada prevista ${person.scheduleEntryTime}`, badge: person.delayMinutes !== undefined ? `+${formatMinutes(person.delayMinutes)}` : 'sem ponto' }))} />
          <RadarCard title="Chegaram atrasados" description="Entrada registrada depois da tolerância configurada." icon={AlertTriangle} tone="warning" emptyText="Nenhum atraso registrado hoje." people={lateArrivals.map((person) => ({ id: person.userId, name: person.userName, department: person.departmentName, detail: `entrou ${timeLabel(person.actualEntryTime)} · previsto ${person.scheduleEntryTime}`, badge: `+${formatMinutes(person.delayMinutes)}` }))} />
          <RadarCard title="Em home office" description="Pessoas remotas com movimentação registrada hoje." icon={Home} tone="blue" emptyText="Ninguém identificado em home office." people={homeWorkers.map((person) => ({ id: person.userId, name: person.userName, department: person.departmentName, detail: recordTypeLabel(person.lastRecordType), badge: timeLabel(person.lastRecordAt) }))} />
          <RadarCard title="Em trabalho externo" description="Atividade externa aprovada para a data de hoje." icon={Briefcase} tone="teal" emptyText="Ninguém em trabalho externo hoje." people={statusPeople(externalWorkers, 'externo')} />
          <RadarCard title="De férias" description="Ausências planejadas e aprovadas para hoje." icon={Umbrella} tone="purple" emptyText="Ninguém de férias hoje." people={statusPeople(vacations, 'férias')} />
          <RadarCard title="Com atestado médico" description="Afastamentos médicos aprovados para o dia inteiro." icon={Stethoscope} tone="neutral" emptyText="Nenhum atestado vigente hoje." people={statusPeople(medicalLeaves, 'abonado')} />
          <RadarCard title="Em folga" description="Folgas aprovadas para a jornada de hoje." icon={UserCheck} tone="teal" emptyText="Ninguém em folga hoje." people={statusPeople(daysOff, 'folga')} />
          <RadarCard title="Com declaração" description="Comparecimento com intervalo de horas abonado." icon={FileCheck2} tone="blue" emptyText="Nenhuma declaração aprovada hoje." people={statusPeople(declarations, 'horas abonadas')} />
        </div>
      </div>

      {(pendingToday > 0 || (summary?.exceptionQueue.length ?? 0) > 0) && (
        <section className="surface-panel flex flex-col gap-4 rounded-2xl border-l-4 border-l-[#9a6918] p-4 sm:flex-row sm:items-center sm:justify-between md:p-5">
          <div><div className="text-sm font-semibold text-[#191717]">Ainda existem decisões esperando você</div><p className="mt-1 text-xs text-[#6e6a6a]">{pendingToday} solicitação(ões) de hoje e {summary?.exceptionQueue.length ?? 0} registro(s) com exceção.</p></div>
          <Link to="/dashboard/pending" className="btn-secondary shrink-0">Abrir fila de pendências</Link>
        </section>
      )}
    </div>
  );
}

function EmployeeOverview({ userName, bank, cumulativeBank, records, remoteEnabled, loading, failed, onRemoteClockIn }: {
  userName?: string;
  bank?: Summary['bankHours'];
  cumulativeBank?: Summary['bankHours'];
  records: Array<{ id: number; record_type: string; record_time: string; status?: string }>;
  remoteEnabled?: boolean;
  loading: boolean;
  failed: boolean;
  onRemoteClockIn: () => void;
}) {
  const dayFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' });
  const currentDate = dayFormatter.format(new Date());
  const today = bank?.dailyBalances.find(day => day.date === currentDate);
  const todayRecords = records.filter(record => dayFormatter.format(new Date(record.record_time)) === currentDate).sort((a, b) => a.record_time.localeCompare(b.record_time));
  const value = (minutes?: number) => loading || failed || minutes === undefined ? '—' : formatMinutes(minutes);
  const shortcuts = [
    { path: '/dashboard/my-point', title: 'Meu espelho de ponto', note: 'Marcações e saldo de cada dia', icon: Clock3 },
    { path: '/dashboard/requests', title: 'Solicitações e documentos', note: 'Ajustes, atestados e declarações', icon: FileCheck2 },
    ...(remoteEnabled ? [{ path: '/dashboard/remote-work?view=mine', title: 'Minha jornada remota', note: 'Planejamento, status e entregas', icon: Home }] : []),
  ];
  return <div className="employee-overview">
    <section className="employee-heading">
      <div><p>{greeting()}, {firstName(userName)}.</p><h2>Sua jornada</h2><span>{todayLabel()}</span></div>
      {remoteEnabled && <button onClick={onRemoteClockIn} className="btn-primary"><Clock3 size={17} />Registrar ponto</button>}
    </section>
    {failed && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Não foi possível carregar todos os saldos. Atualize a página para tentar novamente.</p>}
    <section className="employee-stats" aria-label="Resumo da jornada" aria-busy={loading}>
      {[
        ['Horas hoje', value(today?.workedMinutes), 'Trabalhadas no dia'],
        ['Restante hoje', value(today ? Math.max(today.expectedMinutes - today.workedMinutes, 0) : undefined), 'Para completar a carga prevista'],
        ['Saldo do mês', value(bank?.balanceMinutesTotal), 'Competência atual'],
        ['Saldo geral', value(cumulativeBank?.balanceMinutesTotal), 'Banco de horas acumulado'],
      ].map(([label, amount, note]) => <div key={label}><span>{label}</span><strong>{amount}</strong><small>{note}</small></div>)}
    </section>
    <div className="employee-columns">
      <section className="employee-records">
        <div className="employee-section-title"><h3>Marcações de hoje</h3><Link to="/dashboard/my-point">Ver histórico <ArrowUpRight size={14} /></Link></div>
        {loading ? <p className="employee-empty" role="status">Carregando marcações…</p> : todayRecords.length ? <ol>{todayRecords.map(record => <li key={record.id}><span className="employee-record-marker"><Clock3 size={15} /></span><div><strong>{recordTypeLabel(record.record_type)}</strong><small>{record.status === 'pending_approval' ? 'Aguardando aprovação' : record.status === 'rejected' ? 'Rejeitada' : 'Marcação registrada'}</small></div><time dateTime={record.record_time}>{timeLabel(record.record_time)}</time></li>)}</ol> : <div className="employee-empty"><Clock3 size={24} /><p>Nenhuma marcação hoje</p><span>Os registros do dia aparecerão aqui.</span></div>}
      </section>
      <nav className="employee-shortcuts" aria-label="Atalhos do colaborador"><h3>Acessos rápidos</h3>{shortcuts.map(({path, title, note, icon: Icon}) => <Link key={path} to={path}><Icon size={18} /><div><strong>{title}</strong><span>{note}</span></div><ChevronRight size={16} /></Link>)}</nav>
    </div>
  </div>;
}

export default function OverviewPage() {
  const auth = useAuthStore();
  const role = auth.user?.role ?? 'employee';
  const isManagement = role === 'manager' || role === 'admin';
  const canManageTeam = role === 'admin' || Boolean(auth.user?.leadership_permissions?.includes('manage_team'));
  const [isRemoteModalOpen, setIsRemoteModalOpen] = useState(false);

  const hrSummary = useQuery({
    queryKey: ['overview', 'hr-summary', role, todayKey()],
    queryFn: () => reportsApi.hrSummary({ startDate: isManagement ? todayKey() : monthStartKey(), endDate: todayKey(), operationalOnly: isManagement }),
    enabled: !!auth.token,
    refetchInterval: isManagement ? 60_000 : false,
  });
  const cumulativeBankHours = useQuery({ queryKey: ['my-point', 'cumulative-bank-hours'], queryFn: () => reportsApi.cumulativeBankHours(), enabled: !!auth.token && role === 'employee' });
  const recent = useQuery({ queryKey: ['overview', 'recent-records'], queryFn: async () => (await recordsApi.myRecords()).data, enabled: !!auth.token && role === 'employee' });
  const summary = hrSummary.data?.data;

  return (
    <>
      {isManagement ? <ManagementOverview summary={summary} userName={auth.user?.name} canManageTeam={canManageTeam} /> : (
        <EmployeeOverview userName={auth.user?.name} bank={summary?.bankHours} cumulativeBank={cumulativeBankHours.data?.data.bankHours} records={recent.data ?? []} loading={hrSummary.isLoading || cumulativeBankHours.isLoading || recent.isLoading} failed={hrSummary.isError || cumulativeBankHours.isError || recent.isError} remoteEnabled={auth.user?.remote_clock_in_enabled} onRemoteClockIn={() => setIsRemoteModalOpen(true)} />
      )}
      <RemoteClockInModal isOpen={isRemoteModalOpen} onClose={() => setIsRemoteModalOpen(false)} />
    </>
  );
}
