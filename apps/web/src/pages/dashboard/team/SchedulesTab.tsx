import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, ArrowUpRight, Building2, CalendarDays, Check, ChevronRight, Clock3, Coffee, Search, Users } from 'lucide-react';
import { Link } from 'react-router-dom';
import { usersApi, type TeamUser } from '../../../services/usersApi';
import { useAuthStore } from '../../../stores/authStore';
import EmployeeFormModal from './EmployeeFormModal';

type Schedule = NonNullable<TeamUser['schedule']>;
type ScheduleGroup = { key: string; schedule: Schedule | null; people: TeamUser[]; exempt?: boolean };
const week = [
  { id: 1, label: 'Seg', name: 'Segunda-feira' },
  { id: 2, label: 'Ter', name: 'Terça-feira' },
  { id: 3, label: 'Qua', name: 'Quarta-feira' },
  { id: 4, label: 'Qui', name: 'Quinta-feira' },
  { id: 5, label: 'Sex', name: 'Sexta-feira' },
  { id: 6, label: 'Sáb', name: 'Sábado' },
  { id: 0, label: 'Dom', name: 'Domingo' },
];
const scheduleTypes: Record<Schedule['type'], string> = { fixed: 'Fixa', custom: 'Personalizada', '12x36': '12 × 36', rotative: 'Rotativa' };
const duration = (minutes: number) => `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${String(minutes % 60).padStart(2, '0')}min` : ''}`;
const clock = (time: string) => time.slice(0, 5);
const clockMinutes = (time: string) => { const [hours, minutes] = clock(time).split(':').map(Number); return hours * 60 + minutes; };
const baseMinutes = (schedule: Schedule) => {
  const entry = clockMinutes(schedule.entry_time);
  const exit = clockMinutes(schedule.exit_time);
  return Math.max(exit + (exit < entry ? 1440 : 0) - entry - schedule.lunch_duration, 0);
};
const dayMinutes = (schedule: Schedule, day: number) => {
  const custom = schedule.custom_workload?.[day];
  return typeof custom === 'number' && Number.isFinite(custom) ? Math.max(custom, 0) : schedule.work_days.includes(day) ? baseMinutes(schedule) : 0;
};
const scheduleKey = (schedule: Schedule) => JSON.stringify([
  schedule.type === 'fixed' || schedule.type === 'custom' ? 'weekly' : schedule.type,
  clock(schedule.entry_time), clock(schedule.exit_time), schedule.lunch_duration, schedule.flexible_lunch,
  week.map(day => dayMinutes(schedule, day.id)),
]);
const groupTypeLabel = (group: ScheduleGroup) => {
  const types = new Set(group.people.flatMap(person => person.schedule ? [person.schedule.type] : []));
  return types.size > 1 ? 'Jornada semanal' : group.schedule ? scheduleTypes[group.schedule.type] : '';
};
const groupLabel = (group: ScheduleGroup) => group.exempt ? 'Sem controle de ponto' : group.schedule ? `${clock(group.schedule.entry_time)} às ${clock(group.schedule.exit_time)}` : 'Sem jornada cadastrada';
const groupDays = (schedule: Schedule) => week.filter(day => dayMinutes(schedule, day.id) > 0).map(day => day.label).join(' · ') || 'Sem carga prevista';
const searchable = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR');
const initials = (name: string) => name.split(' ').filter(Boolean).slice(0, 2).map(part => part[0]).join('');

function ScheduleWeek({ schedule }: { schedule: Schedule }) {
  const weeklyMinutes = week.reduce((sum, day) => sum + dayMinutes(schedule, day.id), 0);
  const workingDays = week.filter(day => dayMinutes(schedule, day.id) > 0);
  const overnight = clockMinutes(schedule.exit_time) < clockMinutes(schedule.entry_time);
  return <div className="border-b border-[#e2e6e9] p-4 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h4 className="text-[13px] font-medium text-[#414d59]">Distribuição semanal configurada</h4>
      <span className="text-xs text-[#626e7a]">Total de referência <strong className="ml-1 font-semibold tabular-nums text-[#27313c]">{duration(weeklyMinutes)}</strong></span>
    </div>
    <div className="mt-4 grid grid-cols-4 gap-2 sm:grid-cols-7">
      {week.map(day => {
        const minutes = dayMinutes(schedule, day.id);
        return <div key={day.id} title={`${day.name}: ${minutes > 0 ? duration(minutes) : 'Sem carga prevista'}`} className={`min-w-0 rounded-md border px-2 py-3 text-center ${minutes > 0 ? 'border-[#d5e6e1] bg-[#f3f8f6]' : 'border-[#edf0f2] bg-[#fafbfc]'}`}>
          <span className={`block text-xs ${minutes > 0 ? 'text-[#3c6257]' : 'text-[#727d88]'}`}>{day.label}</span>
          <strong className={`mt-2 block text-[13px] font-semibold tabular-nums ${minutes > 0 ? 'text-[#176e60]' : 'font-normal text-[#727d88]'}`}>{minutes > 0 ? duration(minutes) : 'Livre'}</strong>
          <span className="mt-1 block min-h-4 text-[10px] text-[#626e7a]">{minutes > 0 ? 'Prevista' : 'Sem carga'}</span>
        </div>;
      })}
    </div>
    <div className="mt-4 flex flex-wrap gap-x-5 gap-y-2 text-xs text-[#626e7a]">
      <span className="inline-flex items-center gap-1.5"><Coffee size={14} />Intervalo de {duration(schedule.lunch_duration)} · {schedule.flexible_lunch ? 'flexível' : 'fixo'}</span>
      <span className="inline-flex items-center gap-1.5"><CalendarDays size={14} />{workingDays.length} {workingDays.length === 1 ? 'dia com carga na semana' : 'dias com carga na semana'}</span>
      {overnight && <span>Saída no dia seguinte</span>}
    </div>
    <p className="mt-3 text-xs leading-5 text-[#727d88]">{schedule.type === '12x36' || schedule.type === 'rotative' ? 'Referência dos dias e cargas cadastrados. Esta visão não representa a sequência de plantões.' : 'Cargas previstas antes de feriados, afastamentos e demais ocorrências do período.'}</p>
  </div>;
}

function SchedulePeople({ group, onEdit }: { group: ScheduleGroup; onEdit: (person: TeamUser) => void }) {
  return <div>
    <div className="flex items-center justify-between gap-3 px-4 py-4 sm:px-5">
      <h4 className="text-[13px] font-semibold text-[#27313c]">Colaboradores <span className="ml-1 font-normal text-[#626e7a]">({group.people.length})</span></h4>
      <span className="hidden text-xs text-[#626e7a] sm:block">{group.exempt ? 'Dispensados do ponto' : 'Todos os setores'}</span>
    </div>
    <div className="divide-y divide-[#edf0f2]">
      {group.people.map(person => <div key={person.id} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:flex-nowrap sm:px-5">
        <span aria-hidden="true" className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#f0f3f5] text-[11px] font-medium uppercase text-[#626e7a]">{initials(person.name)}</span>
        <div className="min-w-0 flex-1 basis-[60%] sm:basis-auto">
          <p className="break-words text-[13px] font-medium text-[#27313c]">{person.name}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-[#626e7a]">
            <span className={`inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-md border px-2 py-1 ${person.department ? 'border-[#dce7e2] bg-[#f3f8f6] text-[#49665a]' : 'border-[#e2e6e9] bg-[#f7f8f9]'}`} aria-label={`Setor: ${person.department?.name || 'Sem setor'}`}><Building2 size={12} className="shrink-0" /><span className="min-w-0 break-words">{person.department?.name || 'Sem setor'}</span></span>
            <span>Matrícula {person.registration_number || 'não informada'}</span>
          </div>
        </div>
        {person.status === 'suspended' ? <Link to="/dashboard/team/restrictions" className="inline-flex items-center gap-1 text-xs text-[#9a6918] hover:underline">Afastado / suspenso<ArrowUpRight size={13} /></Link> : <button type="button" onClick={() => onEdit(person)} className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-md border border-[#e2e6e9] px-3 text-xs font-medium text-[#414d59] transition-colors hover:border-[#b7d3ca] hover:bg-[#f3f8f6] hover:text-[#176e60] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#026666]" aria-label={`Abrir cadastro de ${person.name} para ajustar a jornada`}>Abrir cadastro<ArrowUpRight size={13} /></button>}
      </div>)}
    </div>
  </div>;
}

export default function SchedulesTab() {
  const auth = useAuthStore();
  const queryClient = useQueryClient();
  const canManage = auth.user?.role === 'admin' || Boolean(auth.user?.leadership_permissions?.includes('manage_team'));
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('active');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [editingUser, setEditingUser] = useState<TeamUser | null>(null);
  const team = useQuery({
    queryKey: ['users', 'team'],
    queryFn: async () => (await usersApi.team()).data,
    enabled: Boolean(auth.token && canManage),
  });

  const groups = useMemo(() => {
    const map = new Map<string, ScheduleGroup>();
    for (const person of team.data ?? []) {
      if (status === 'active' && person.status !== 'active') continue;
      const exempt = person.requires_time_tracking === false;
      const key = exempt ? 'exempt' : person.schedule ? scheduleKey(person.schedule) : 'missing';
      const group = map.get(key);
      if (group) group.people.push(person);
      else map.set(key, { key, schedule: exempt ? null : person.schedule ?? null, people: [person], exempt });
    }
    return [...map.values()].sort((a, b) => {
      const priority = (group: ScheduleGroup) => group.key === 'missing' ? 0 : group.exempt ? 2 : 1;
      return priority(a) - priority(b) || b.people.length - a.people.length || groupLabel(a).localeCompare(groupLabel(b), 'pt-BR') || a.key.localeCompare(b.key);
    });
  }, [team.data, status]);
  const query = searchable(search.trim());
  const filtered = useMemo(() => groups.filter(group => {
    const matchesSchedule = searchable(`${groupLabel(group)} ${group.schedule ? `${groupTypeLabel(group)} ${groupDays(group.schedule)}` : ''}`).includes(query);
    return matchesSchedule || group.people.some(person => searchable(`${person.name} ${person.department?.name ?? ''} ${person.registration_number}`).includes(query));
  }), [groups, query]);
  const selected = filtered.find(group => group.key === selectedKey) ?? filtered[0];
  const configured = groups.filter(group => group.schedule);
  const withoutSchedule = groups.find(group => group.key === 'missing');
  const exemptCount = groups.find(group => group.exempt)?.people.length ?? 0;
  const peopleCount = groups.reduce((sum, group) => sum + group.people.length, 0);
  const shownPeople = filtered.reduce((sum, group) => sum + group.people.length, 0);

  if (!canManage) return <p className="py-10 text-center text-sm text-[#626e7a]">Você não tem permissão para gerenciar jornadas.</p>;

  return <div className="space-y-5 text-[13px] text-[#27313c]">
    <header className="flex flex-wrap items-start justify-between gap-4">
      <div><h2 className="text-[25px] font-semibold leading-tight tracking-[-0.03em]">Jornadas da equipe</h2><p className="mt-2 max-w-2xl text-[13px] leading-6 text-[#626e7a]">Veja quem trabalha em cada horário, compare a semana e encontre cadastros que precisam de ajuste.</p></div>
      <span className="inline-flex items-center gap-2 rounded-md border border-[#e2e6e9] bg-white px-3 py-2 text-xs text-[#626e7a]"><Users size={15} />{auth.user?.company?.name}</span>
    </header>

    {!team.isLoading && !team.isError && <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-y border-[#e2e6e9] py-3 text-xs text-[#626e7a]" aria-label="Resumo das jornadas">
      <span><strong className="mr-1 font-semibold tabular-nums text-[#27313c]">{peopleCount}</strong> colaboradores {status === 'active' ? 'ativos' : 'na consulta'}</span>
      <span><strong className="mr-1 font-semibold tabular-nums text-[#27313c]">{configured.length}</strong> configurações de jornada</span>
      <button type="button" onClick={() => { setSearch(''); setSelectedKey('missing'); }} disabled={!withoutSchedule} className={`inline-flex items-center gap-1.5 rounded-sm underline-offset-4 enabled:hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#026666] ${withoutSchedule ? 'text-[#9a6918]' : 'text-[#626e7a]'}`}><AlertCircle size={13} /><strong className="font-semibold tabular-nums">{withoutSchedule?.people.length ?? 0}</strong> sem jornada</button>
      <button type="button" onClick={() => { setSearch(''); setSelectedKey('exempt'); }} disabled={!exemptCount} className="rounded-sm underline-offset-4 enabled:hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#026666]"><strong className="mr-1 font-semibold tabular-nums">{exemptCount}</strong> sem controle de ponto</button>
    </div>}

    <div className="flex flex-col gap-3 sm:flex-row">
      <label className="relative min-w-0 flex-1"><span className="sr-only">Buscar colaborador, setor, matrícula ou horário</span><Search aria-hidden="true" size={16} className="pointer-events-none absolute left-3 top-3 text-[#75818d]" /><input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Buscar colaborador, setor, matrícula ou horário" className="h-10 w-full rounded-md border border-[#dce1e5] bg-white pl-10 pr-3 text-[13px] outline-none placeholder:text-[#818b95] focus:border-[#026666] focus:ring-2 focus:ring-[#026666]/10" /></label>
      <label className="sm:w-52"><span className="sr-only">Situação do colaborador</span><select value={status} onChange={event => setStatus(event.target.value)} className="h-10 w-full rounded-md border border-[#dce1e5] bg-white px-3 text-[13px] outline-none focus:border-[#026666] focus:ring-2 focus:ring-[#026666]/10"><option value="active">Somente ativos</option><option value="all">Incluir afastados / suspensos</option></select></label>
    </div>

    {search.trim() && <p className="text-xs leading-5 text-[#626e7a]">A busca encontra jornadas pelo colaborador ou setor e mantém todos os integrantes do grupo visíveis.</p>}

    {team.isLoading ? <div role="status" className="rounded-lg border border-[#e2e6e9] bg-white px-6 py-16 text-center text-[#626e7a]">Carregando jornadas da equipe…</div> : team.isError ? <div role="alert" className="rounded-lg border border-[#ebd5d5] bg-white p-6"><h3 className="font-medium text-[#a33131]">Não foi possível carregar as jornadas.</h3><p className="mt-2 text-xs text-[#626e7a]">Tente novamente para consultar as configurações atuais.</p><button type="button" onClick={() => void team.refetch()} className="btn-secondary mt-4">Tentar novamente</button></div> : selected ? <div className="grid items-start gap-4 xl:grid-cols-[minmax(250px,0.85fr)_minmax(0,2fr)]">
      <section className="min-w-0 overflow-hidden rounded-lg border border-[#e2e6e9] bg-white" aria-label="Configurações de jornada">
        <div className="border-b border-[#e2e6e9] px-4 py-3"><h3 className="text-[13px] font-semibold">Configurações encontradas</h3><p className="mt-1 text-xs text-[#626e7a]">{shownPeople} colaboradores · {filtered.length} grupos</p></div>
        <div className="divide-y divide-[#edf0f2]">{filtered.map(group => <button key={group.key} type="button" aria-pressed={selected.key === group.key} aria-controls="schedule-detail" onClick={() => setSelectedKey(group.key)} className={`relative flex w-full items-center gap-3 px-4 py-4 text-left transition-colors focus-visible:z-10 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#026666] ${selected.key === group.key ? 'bg-[#f0f7f4] shadow-[inset_3px_0_0_#117c72]' : 'hover:bg-[#f8faf9]'}`}>
          <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md ${group.key === 'missing' ? 'bg-[#fff4df] text-[#9a6918]' : 'bg-[#f0f3f5] text-[#626e7a]'}`}>{group.key === 'missing' ? <AlertCircle size={16} /> : group.exempt ? <Check size={16} /> : <Clock3 size={16} />}</span>
          <span className="min-w-0 flex-1"><strong className="block break-words text-[13px] font-medium tabular-nums">{groupLabel(group)}</strong><span className="mt-1 block text-xs leading-5 text-[#626e7a]">{group.schedule ? `${groupTypeLabel(group)} · ${groupDays(group.schedule)}` : group.exempt ? 'Dispensados no cadastro' : 'Controle de ponto habilitado'}</span><span className="mt-1.5 block text-xs text-[#626e7a]">{group.people.length} {group.people.length === 1 ? 'colaborador' : 'colaboradores'}</span></span>
          <ChevronRight size={16} className="shrink-0 text-[#84918b]" />
        </button>)}</div>
      </section>

      <section id="schedule-detail" aria-labelledby="schedule-detail-title" className="min-w-0 overflow-hidden rounded-lg border border-[#e2e6e9] bg-white">
        <div className="border-b border-[#e2e6e9] p-4 sm:p-5">
          <p className="text-xs font-medium text-[#626e7a]">{selected.schedule ? `${groupTypeLabel(selected)} · Configuração em comum` : 'Situação cadastral'}</p>
          <h3 id="schedule-detail-title" className="mt-2 text-xl font-semibold tracking-tight tabular-nums">{groupLabel(selected)}</h3>
          <p className="mt-2 text-xs leading-6 text-[#626e7a]">{selected.exempt ? 'Estes colaboradores estão dispensados do controle de ponto no cadastro. Não entram na apuração de jornada.' : selected.schedule ? 'Colaboradores com os mesmos horários, intervalo e cargas diárias aparecem juntos, independentemente do setor. Para ajustar uma jornada, abra o cadastro da pessoa.' : 'Estes colaboradores controlam ponto, mas não possuem uma jornada cadastrada. Confira a configuração de cada pessoa.'}</p>
        </div>
        {selected.schedule && <ScheduleWeek schedule={selected.schedule} />}
        <SchedulePeople group={selected} onEdit={setEditingUser} />
      </section>
    </div> : <section className="rounded-lg border border-[#e2e6e9] bg-white px-6 py-14 text-center"><Search size={25} className="mx-auto text-[#89949e]" /><h3 className="mt-3 text-sm font-medium">{search ? 'Nenhuma jornada corresponde à busca' : 'Nenhum colaborador nesta consulta'}</h3><p className="mt-2 text-xs text-[#626e7a]">{search ? 'Busque por outro nome, setor, matrícula ou horário.' : 'Revise o filtro de situação ou os cadastros da equipe.'}</p>{search && <button type="button" onClick={() => setSearch('')} className="btn-secondary mt-4">Limpar busca</button>}</section>}

    <p className="flex items-start gap-2 text-xs leading-6 text-[#626e7a]"><CalendarDays size={15} className="mt-1 shrink-0" />As jornadas continuam vinculadas ao cadastro de cada colaborador. Os grupos facilitam a consulta e não são modelos de escala nem uma apuração de horas trabalhadas.</p>

    {editingUser && <EmployeeFormModal key={editingUser.id} user={{ ...editingUser, schedule: editingUser.schedule ?? undefined, hire_date: editingUser.hire_date ?? undefined }} onClose={() => setEditingUser(null)} onSuccess={async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['users', 'team'] }),
        queryClient.invalidateQueries({ queryKey: ['departments'] }),
      ]);
      setEditingUser(null);
    }} />}
  </div>;
}
