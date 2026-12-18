import { useState, useEffect, useMemo, useRef } from 'react';
import { Check, X } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { useAuthStore } from '../../../stores/authStore';
import { usersApi, type TeamUser } from '../../../services/usersApi';
import { departmentsApi } from '../../../services/departmentsApi';
import { remoteWorkApi, type RemoteWorkDetailMode } from '../../../services/remoteWorkApi';

const _weekDayOptions = [
  { label: 'Dom', value: 0 },
  { label: 'Seg', value: 1 },
  { label: 'Ter', value: 2 },
  { label: 'Qua', value: 3 },
  { label: 'Qui', value: 4 },
  { label: 'Sex', value: 5 },
  { label: 'Sab', value: 6 },
];

const scheduleToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const legacyScheduleDate = '1000-01-01';
type ScheduleVersion = NonNullable<TeamUser['schedule_versions']>[number];

const normalizeWorkDays = (value: unknown): number[] => {
  if (Array.isArray(value)) return value.map(Number).filter((day) => day >= 0 && day <= 6);
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.map(Number).filter((day) => day >= 0 && day <= 6) : [1, 2, 3, 4, 5];
    } catch {
      return [1, 2, 3, 4, 5];
    }
  }
  return [1, 2, 3, 4, 5];
};

interface UserFormProps {
  schedule_versions?: TeamUser['schedule_versions'];
  id?: number;
  name?: string;
  cpf?: string;
  email?: string;
  role?: string;
  work_type?: string;
  manager_id?: number | null;
  department_id?: number | null;
  pin_code?: string | null;
  status?: string;
  schedule?: {
    entry_time?: string | Date;
    exit_time?: string | Date;
    lunch_duration?: number;
    flexible_lunch?: boolean;
    work_days?: number[] | string;
    custom_workload?: Record<number, number> | string | null;
  };
  remote_clock_in_enabled?: boolean;
  remote_work_detail_mode?: RemoteWorkDetailMode;
  remote_clock_in_justification?: string | null;
  hire_date?: string;
  requires_time_tracking?: boolean;
}

const normalizeWorkload = (value: NonNullable<UserFormProps['schedule']>['custom_workload']) => {
  if (typeof value === 'string') {
    try { return JSON.parse(value) as Record<number, number> | null; } catch { return null; }
  }
  return value ?? null;
};

const scheduleFormValues = (schedule?: UserFormProps['schedule'] | null) => ({
  use_custom_schedule: Boolean(schedule),
  custom_entry_time: schedule?.entry_time ? String(schedule.entry_time).slice(0, 5) : '09:00',
  custom_exit_time: schedule?.exit_time ? String(schedule.exit_time).slice(0, 5) : '18:00',
  custom_lunch_duration: String(schedule?.lunch_duration ?? 60),
  custom_flexible_lunch: schedule?.flexible_lunch ?? true,
  custom_work_days: normalizeWorkDays(schedule?.work_days),
  custom_workload: normalizeWorkload(schedule?.custom_workload) ?? {},
});

export default function EmployeeFormModal({ user, onClose, onSuccess }: { user?: UserFormProps; onClose: () => void; onSuccess: () => void | Promise<void> }) {
  const auth = useAuthStore();
  const queryClient = useQueryClient();
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialogRef.current?.showModal(); }, []);
  const [userForm, setUserForm] = useState({
    name: user?.name || '',
    cpf: user?.cpf || '',
    email: user?.email || '',
    password: '',
    work_type: user?.work_type || 'presential',
    role: user?.role === 'admin' ? 'manager' : (user?.role || 'employee'),
    manager_id: user?.manager_id || '',
    department_id: user?.department_id || '',
    pin_code: user?.pin_code || '',
    status: user?.status || 'active',
    ...scheduleFormValues(user?.schedule),
    remote_clock_in_enabled: user?.remote_clock_in_enabled ?? false,
    remote_work_detail_mode: user?.remote_work_detail_mode ?? 'inherit' as RemoteWorkDetailMode,
    remote_clock_in_justification: user?.remote_clock_in_justification || '',
    hire_date: user?.hire_date || '',
    requires_time_tracking: user?.requires_time_tracking ?? true,
  });

  useEffect(() => {
    if (user) {
      setUserForm({
        name: user.name || '',
        cpf: user.cpf || '',
        email: user.email || '',
        password: '',
        work_type: user.work_type || 'presential',
        role: user.role === 'admin' ? 'manager' : (user.role || 'employee'),
        manager_id: user.manager_id || '',
        department_id: user.department_id || '',
        pin_code: user.pin_code || '',
        status: user.status || 'active',
        ...scheduleFormValues(user.schedule),
        remote_clock_in_enabled: user.remote_clock_in_enabled ?? false,
        remote_work_detail_mode: user.remote_work_detail_mode ?? 'inherit',
        remote_clock_in_justification: user.remote_clock_in_justification || '',
        hire_date: user.hire_date || '',
        requires_time_tracking: user.requires_time_tracking ?? true,
      });
    }
  }, [user]);

  const remotePolicy = useQuery({ queryKey: ['remote-work', auth.user?.company.id, 'policy'], queryFn: remoteWorkApi.policy, enabled: Boolean(auth.token && userForm.remote_clock_in_enabled) });
  const depts = useQuery({
    queryKey: ['departments'],
    queryFn: async () => {
      const res = await departmentsApi.list();
      return res.data;
    },
    enabled: !!auth.token && (auth.user?.role === 'manager' || auth.user?.role === 'admin'),
  });

  const managers = useQuery({
    queryKey: ['users', 'managers'],
    queryFn: async () => {
      const res = await usersApi.managers();
      return res.data;
    },
    enabled: !!auth.token && auth.user?.role === 'admin',
  });

  const passwordRequirements = useMemo(() => [
    { label: '8 a 72 caracteres', valid: userForm.password.length >= 8 && userForm.password.length <= 72 },
    { label: 'Uma letra maiúscula', valid: /[A-Z]/.test(userForm.password) },
    { label: 'Uma letra minúscula', valid: /[a-z]/.test(userForm.password) },
    { label: 'Um número', valid: /[0-9]/.test(userForm.password) },
  ], [userForm.password]);
  const hasValidNewPassword = passwordRequirements.every((requirement) => requirement.valid);
  const passwordIsValid = user ? userForm.password.length === 0 || hasValidNewPassword : hasValidNewPassword;

  const [scheduleDateOverride, setScheduleDateOverride] = useState<string>();
  const [editingScheduleVersion, setEditingScheduleVersion] = useState<ScheduleVersion | null>(null);
  const [creatingScheduleVersion, setCreatingScheduleVersion] = useState(false);
  const today = scheduleToday();
  const scheduleHistory = [...(user?.schedule_versions ?? [])].reverse();
  const activeVersion = scheduleHistory.find(version => version.effective_from !== legacyScheduleDate && version.effective_from <= today);
  const schedulePayload = userForm.use_custom_schedule ? {
    entry_time: userForm.custom_entry_time, exit_time: userForm.custom_exit_time,
    lunch_duration: Number(userForm.custom_lunch_duration || 0), flexible_lunch: userForm.custom_flexible_lunch,
    work_days: [...userForm.custom_work_days].sort(),
    custom_workload: Object.keys(userForm.custom_workload).length ? userForm.custom_workload : null,
  } : null;
  const scheduleSignature = (value: typeof schedulePayload) => value ? JSON.stringify({ ...value,
    work_days: [...value.work_days].sort(), custom_workload: Object.entries(value.custom_workload ?? {}).sort(([a], [b]) => a.localeCompare(b)),
  }) : 'null';
  const savedSchedule = editingScheduleVersion ? editingScheduleVersion.schedule : user?.schedule;
  const originalSchedule = savedSchedule ? {
    entry_time: String(savedSchedule.entry_time).slice(0, 5), exit_time: String(savedSchedule.exit_time).slice(0, 5),
    lunch_duration: savedSchedule.lunch_duration ?? 60, flexible_lunch: savedSchedule.flexible_lunch ?? true,
    work_days: normalizeWorkDays(savedSchedule.work_days), custom_workload: normalizeWorkload(savedSchedule.custom_workload),
  } : null;
  const scheduleDetailsChanged = scheduleSignature(schedulePayload) !== scheduleSignature(originalSchedule);
  const savedEffectiveFrom = (editingScheduleVersion ?? activeVersion)?.effective_from ?? '';
  const scheduleEffectiveFrom = scheduleDateOverride ?? ((scheduleDetailsChanged || creatingScheduleVersion) && !editingScheduleVersion ? today : savedEffectiveFrom);
  const scheduleDateChanged = scheduleDateOverride !== undefined && scheduleEffectiveFrom !== savedEffectiveFrom;
  const correctsActiveVersion = !creatingScheduleVersion && activeVersion && scheduleDateChanged &&
    (!scheduleDetailsChanged || scheduleEffectiveFrom < activeVersion.effective_from);
  const versionToUpdate = editingScheduleVersion ?? (correctsActiveVersion ? activeVersion : undefined);
  const scheduleChanged = !user || scheduleDetailsChanged || scheduleDateChanged;

  const canSaveUser =
    userForm.name.trim().length >= 3 &&
    userForm.email.trim().length >= 5 &&
    (user || userForm.cpf.trim().length >= 11) &&
    passwordIsValid &&
    (!user || !scheduleChanged || Boolean(scheduleEffectiveFrom)) &&
    (!userForm.requires_time_tracking || !userForm.remote_clock_in_enabled || userForm.remote_clock_in_justification.trim().length > 5);

  const saveUser = useMutation({
    mutationFn: async () => {
      const payload: Record<string, unknown> = {
        name: userForm.name,
        email: userForm.email,
        work_type: userForm.work_type,
        role: auth.user?.role === 'admin' ? userForm.role : user?.role || 'employee',
        manager_id: auth.user?.role === 'admin' && userForm.manager_id ? Number(userForm.manager_id) : user?.manager_id || null,
        department_id: auth.user?.role === 'admin' ? (userForm.department_id ? Number(userForm.department_id) : null) : user?.department_id || auth.user?.department_id || null,
        status: userForm.status,
        requires_time_tracking: userForm.requires_time_tracking,
        remote_clock_in_enabled: userForm.requires_time_tracking && Boolean(userForm.remote_clock_in_enabled),
        remote_work_detail_mode: userForm.remote_work_detail_mode,
        remote_clock_in_justification: userForm.requires_time_tracking && userForm.remote_clock_in_enabled ? userForm.remote_clock_in_justification : null,
        hire_date: userForm.hire_date || null,
      };

      if (!user || userForm.pin_code.trim()) {
        payload.pin_code = userForm.pin_code.trim() ? userForm.pin_code.trim() : null;
      }

      if (!user || scheduleDetailsChanged) payload.work_schedule = schedulePayload;
      if (user && scheduleChanged) {
        payload.schedule_effective_from = scheduleEffectiveFrom;
        if (versionToUpdate) payload.schedule_version_id = versionToUpdate.id;
      }

      if (userForm.password) payload.password = userForm.password;

      if (user) {
        if (!user.id) throw new Error('ID do usuário não encontrado');
        return usersApi.updateEmployee(user.id, payload as Parameters<typeof usersApi.updateEmployee>[1]);
      }

      payload.cpf = userForm.cpf;
      payload.registration_number = Math.floor(Math.random() * 1000000).toString();
      return usersApi.createEmployee(payload as Parameters<typeof usersApi.createEmployee>[0]);
    },
    onSuccess: async () => {
      if (scheduleChanged) {
        void queryClient.invalidateQueries({ queryKey: ['reports'] });
        void queryClient.invalidateQueries({ queryKey: ['my-point'] });
        void queryClient.invalidateQueries({ queryKey: ['overview'] });
        void queryClient.invalidateQueries({ queryKey: ['analytics'] });
      }
      await onSuccess();
      toast.success(user ? 'Colaborador atualizado.' : 'Colaborador cadastrado.');
    },
    onError: (error: unknown) => {
      const apiError = error as { response?: { data?: { error?: string } } };
      toast.error(apiError.response?.data?.error || 'Erro ao salvar colaborador.');
    },
  });

  return (
    <dialog ref={dialogRef} aria-labelledby="employee-form-title" onClose={onClose} onCancel={event => { if (saveUser.isPending) event.preventDefault(); }} className="employee-dialog m-auto w-[calc(100%-2rem)] max-w-3xl rounded-xl border border-[#dfe3e6] bg-white p-0 shadow-xl backdrop:bg-black/50">
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[#e2e5e7] px-5 py-4">
          <div>
            <h2 id="employee-form-title" className="text-lg font-semibold tracking-tight text-[#20262d]">{user ? 'Editar colaborador' : 'Novo colaborador'}</h2>
            <p className="mt-1 text-xs text-[#6b7280]">{user?.name || 'Dados pessoais, jornada e acesso ao sistema'}</p>
          </div>
          <button onClick={onClose} disabled={saveUser.isPending} aria-label="Fechar cadastro" className="btn-ghost"><X size={18} /></button>
        </div>

        <div className="employee-dialog-content min-h-0 flex-1 space-y-6 overflow-y-auto overscroll-contain p-5">
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="employee-name" className="field-label">Nome completo</label>
              <input id="employee-name" className="field-input" placeholder="Ex: João da Silva" value={userForm.name} onChange={(e) => setUserForm((state) => ({ ...state, name: e.target.value }))} />
            </div>

            {!user && (
              <div className="space-y-1.5">
                <label className="field-label">CPF</label>
                <input className="field-input" placeholder="000.000.000-00" value={userForm.cpf} onChange={(e) => setUserForm((state) => ({ ...state, cpf: e.target.value }))} />
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="employee-email" className="field-label">E-mail corporativo</label>
              <input id="employee-email" className="field-input" placeholder="joao@empresa.com" value={userForm.email} onChange={(e) => setUserForm((state) => ({ ...state, email: e.target.value }))} />
            </div>

            <div className="space-y-1.5">
              <label className="field-label">{user ? 'Nova senha' : 'Senha inicial'}</label>
              <input className="field-input" type="password" autoComplete="new-password" maxLength={72} placeholder={user ? 'Deixe em branco para manter a senha atual' : 'Crie uma senha segura'} value={userForm.password} onChange={(e) => setUserForm((state) => ({ ...state, password: e.target.value }))} />
              {(!user || userForm.password.length > 0) && (
                <div className="mt-2 grid grid-cols-1 gap-1.5 rounded-xl border border-[#ebe8e8] bg-[#f8f6f6] p-3 sm:grid-cols-2">
                  {passwordRequirements.map((requirement) => (
                    <div key={requirement.label} className={`flex items-center gap-1.5 text-[11px] font-medium ${requirement.valid ? 'text-[#026666]' : 'text-[#8b8686]'}`}>
                      <Check className="h-3.5 w-3.5" />
                      {requirement.label}
                    </div>
                  ))}
                </div>
              )}
              {user && userForm.password.length === 0 && <p className="mt-1 text-xs text-[#6e6a6a]">A senha já cadastrada não será alterada.</p>}
            </div>

            <div className="space-y-1.5">
              <label className="field-label">Modalidade de trabalho</label>
              <select className="field-input" value={userForm.work_type} onChange={(e) => setUserForm((state) => ({ ...state, work_type: e.target.value }))}>
                <option value="presential">Presencial</option>
                <option value="hybrid">Híbrido</option>
                <option value="remote">Home Office</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="field-label">PIN do totem</label>
              <input className="field-input" inputMode="numeric" pattern="[0-9]*" placeholder={user ? 'Deixe em branco para manter' : '4 a 10 dígitos'} value={userForm.pin_code} onChange={(e) => setUserForm((state) => ({ ...state, pin_code: e.target.value.replace(/\D/g, '').slice(0, 10) }))} />
            </div>

            <div className="space-y-1.5">
              <label className="field-label">Status</label>
              <select className="field-input" value={userForm.status} onChange={(e) => setUserForm((state) => ({ ...state, status: e.target.value as 'active' | 'inactive' }))}>
                <option value="active">Ativo</option>
                <option value="inactive">Inativo</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="field-label">Data de Admissão / Início do Banco de Horas</label>
              <input
                type="date"
                min="1900-01-01"
                className="field-input"
                value={userForm.hire_date}
                onChange={(e) => setUserForm((state) => ({ ...state, hire_date: e.target.value }))}
              />
              <p className="mt-1 text-xs text-[#6e6a6a]">Dias anteriores a esta data ficam fora de todos os cálculos do banco de horas, sem crédito ou débito.</p>
            </div>
          </div>

          {auth.user?.role === 'admin' && <div className="border-t border-[#ece8e8] pt-6">
            <div className={`rounded-[14px] border p-4 ${userForm.requires_time_tracking ? 'border-[#b9dede] bg-[#edf8f8]' : 'border-[#e2dddd] bg-[#f6f4f4]'}`}>
              <label className="flex cursor-pointer items-start gap-3">
                <input type="checkbox" className="mt-1 h-4 w-4 rounded border-[#c8c3c3] text-[#026666] focus:ring-[#026666]" checked={userForm.requires_time_tracking} onChange={(event) => setUserForm((state) => ({ ...state, requires_time_tracking: event.target.checked, remote_clock_in_enabled: event.target.checked ? state.remote_clock_in_enabled : false }))} />
                <span><span className="block text-sm font-semibold text-[#191717]">Controla ponto</span><span className="mt-1 block text-xs leading-5 text-[#6e6a6a]">Quando desativado, o usuário não aparece no totem e fica fora de jornadas, atrasos, ausências, banco de horas, pendências e relatórios de ponto.</span></span>
              </label>
            </div>
          </div>}

          <div className={`space-y-4 border-t border-[#ece8e8] pt-6 ${userForm.requires_time_tracking ? '' : 'pointer-events-none opacity-45'}`}>
            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="text-xs font-semibold uppercase tracking-[0.18em] text-[#026666]">Jornada</div>
                <div className="mt-1 text-sm text-[#6e6a6a]">Defina uma jornada customizada quando o colaborador não seguir a escala padrão.</div>
              </div>
              <label className="flex items-center gap-2 text-sm text-[#191717]">
                <input type="checkbox" checked={userForm.use_custom_schedule} onChange={(e) => setUserForm((state) => ({ ...state, use_custom_schedule: e.target.checked }))} />
                Usar jornada customizada
              </label>
            </div>

            {user && <div className="grid gap-4 rounded-xl border border-[#d7e7e3] bg-[#f4f9f7] p-4 sm:grid-cols-[minmax(0,1fr)_12rem]">
              <div>
                <p className="text-sm font-semibold text-[#194b45]">{creatingScheduleVersion ? 'Nova jornada' : 'Vigência da jornada'}</p>
                <p className="mt-1 text-xs leading-6 text-[#56716c]">{versionToUpdate ? 'As alterações serão aplicadas à jornada selecionada no histórico.' : 'Informe a data em que o novo horário começou ou vai começar.'}</p>
                {(activeVersion || editingScheduleVersion) && !creatingScheduleVersion && <button type="button" className="btn-ghost mt-1 text-xs" onClick={() => {
                  if (editingScheduleVersion) {
                    setScheduleDateOverride(undefined);
                    setUserForm(state => ({ ...state, ...scheduleFormValues(user.schedule) }));
                  }
                  setEditingScheduleVersion(null);
                  setCreatingScheduleVersion(true);
                }}>Nova jornada</button>}
              </div>
              <label className="space-y-1.5 text-xs font-medium text-[#194b45]">Início da vigência<input type="date" min="1900-01-01" value={scheduleEffectiveFrom} onChange={event => setScheduleDateOverride(event.target.value)} className="field-input mt-1 w-full" /></label>
            </div>}

            {scheduleHistory.length > 0 && <details className="rounded-xl border border-[#ece8e8] bg-white">
              <summary className="cursor-pointer px-4 py-3 text-sm font-medium text-[#414d59]">Histórico de jornadas <span className="ml-2 text-xs font-normal text-[#6e6a6a]">{scheduleHistory.filter(version => version.effective_from > today).length} programada(s)</span></summary>
              <ol className="divide-y divide-[#ece8e8] border-t border-[#ece8e8] px-4">
                {scheduleHistory.map(version => <li key={version.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
                  <div><p className="font-medium text-[#414d59]">{version.effective_from === legacyScheduleDate ? 'Jornada anterior à implantação do histórico' : `A partir de ${version.effective_from.split('-').reverse().join('/')}`}</p><p className="mt-1 text-[#6e6a6a]">{version.schedule ? `${version.schedule.entry_time} às ${version.schedule.exit_time} · ${version.schedule.lunch_duration} min de intervalo` : 'Sem jornada definida'}</p></div>
                  {version.effective_from !== legacyScheduleDate && <button type="button" className="btn-ghost text-xs" aria-pressed={editingScheduleVersion?.id === version.id} onClick={() => {
                    setScheduleDateOverride(undefined);
                    setCreatingScheduleVersion(false);
                    setEditingScheduleVersion(version);
                    setUserForm(state => ({ ...state, ...scheduleFormValues(version.schedule) }));
                  }}>Editar vigência</button>}
                </li>)}
              </ol>
            </details>}

            {userForm.use_custom_schedule && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-4">
                  <div className="space-y-1.5">
                    <label className="field-label">Entrada (Padrão)</label>
                    <input type="time" className="field-input" value={userForm.custom_entry_time} onChange={(e) => setUserForm((state) => ({ ...state, custom_entry_time: e.target.value }))} />
                  </div>
                  <div className="space-y-1.5">
                    <label className="field-label">Saída (Padrão)</label>
                    <input type="time" className="field-input" value={userForm.custom_exit_time} onChange={(e) => setUserForm((state) => ({ ...state, custom_exit_time: e.target.value }))} />
                  </div>
                  <div className="space-y-1.5">
                    <label className="field-label">Almoço (min)</label>
                    <input type="number" min="0" max="240" className="field-input" value={userForm.custom_lunch_duration} onChange={(e) => setUserForm((state) => ({ ...state, custom_lunch_duration: e.target.value }))} />
                  </div>
                  <label className="flex items-end gap-2 pb-3 text-sm text-[#191717]">
                    <input type="checkbox" checked={userForm.custom_flexible_lunch} onChange={(e) => setUserForm((state) => ({ ...state, custom_flexible_lunch: e.target.checked }))} />
                    Almoço flexível
                  </label>
                </div>
                
                <div className="space-y-2 mt-4">
                  {/* <div className="bg-red-100 p-2 text-xs">DEBUG: {JSON.stringify(userForm.custom_workload)}</div> */}
                  <label className="field-label">Dias trabalhados na semana e Carga Horária Específica</label>
                  <p className="text-xs text-[#6e6a6a]">Selecione os dias e, se necessário, preencha uma carga horária específica para o dia (ex: Sexta-feira = 480 min para 8h de trabalho). Deixe em branco para usar o cálculo padrão de Entrada/Saída.</p>
                  <div className="flex flex-wrap gap-3">
                    {[
                      { id: 1, label: 'Seg', name: 'Segunda-feira' },
                      { id: 2, label: 'Ter', name: 'Terça-feira' },
                      { id: 3, label: 'Qua', name: 'Quarta-feira' },
                      { id: 4, label: 'Qui', name: 'Quinta-feira' },
                      { id: 5, label: 'Sex', name: 'Sexta-feira' },
                      { id: 6, label: 'Sáb', name: 'Sábado' },
                      { id: 0, label: 'Dom', name: 'Domingo' },
                    ].map((day) => (
                      <div key={day.id} className="flex flex-col gap-2 p-3 border border-[#ece8e8] rounded-lg bg-white w-full sm:w-[calc(50%-0.5rem)] lg:w-[calc(33.333%-0.75rem)]">
                        <label className="flex items-center gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={userForm.custom_work_days.includes(day.id)}
                            onChange={(e) => {
                              const newDays = e.target.checked
                                ? [...userForm.custom_work_days, day.id].sort((a, b) => (a === 0 ? 1 : b === 0 ? -1 : a - b))
                                : userForm.custom_work_days.filter((d) => d !== day.id);
                              setUserForm((state) => ({ ...state, custom_work_days: newDays }));
                            }}
                            className="rounded border-[#ece8e8] text-[#026666] focus:ring-[#026666]"
                          />
                          <span className="text-sm font-medium text-[#191717]">{day.name}</span>
                        </label>
                        {userForm.custom_work_days.includes(day.id) && (
                          <div className="pl-6">
                            <input
                              type="number"
                              min="0"
                              placeholder="Minutos (ex: 480 para 8h)"
                              className="field-input text-xs"
                              value={(userForm.custom_workload as Record<string, number>)[day.id] ?? (userForm.custom_workload as Record<string, number>)[String(day.id)] ?? ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                setUserForm((state) => {
                                  const updated = { ...state.custom_workload } as Record<string, number>;
                                  if (!val) {
                                    delete updated[String(day.id)];
                                  } else {
                                    updated[String(day.id)] = Number(val);
                                  }
                                  return { ...state, custom_workload: updated };
                                });
                              }}
                            />
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>


              </div>
            )}
          </div>

          {(auth.user?.role === 'admin' || auth.user?.role === 'manager') && (
            <div className="mt-2 grid grid-cols-1 gap-5 border-t border-[#ece8e8] pt-6 md:grid-cols-2 lg:grid-cols-3">
              <div className="space-y-1.5">
                <label className="field-label">Setor</label>
                <select 
                  className="field-input" 
                  value={userForm.department_id} 
                  onChange={(e) => setUserForm((state) => ({ ...state, department_id: e.target.value }))}
                  disabled={auth.user?.role === 'manager'}
                >
                  <option value="">Nenhum</option>
                  {depts.data?.map((dept: { id: number; name: string }) => (
                    <option key={dept.id} value={dept.id}>{dept.name}</option>
                  ))}
                </select>
              </div>

              {auth.user?.role === 'admin' && (
                <>
                  <div className="space-y-1.5">
                    <label className="field-label">Perfil de acesso</label>
                    <select className="field-input" value={userForm.role} onChange={(e) => setUserForm((state) => ({ ...state, role: e.target.value as 'employee' | 'manager', manager_id: '' }))}>
                      <option value="employee">Colaborador Padrão</option>
                      <option value="manager">Líder / Gestor</option>
                    </select>
                  </div>

                  {userForm.role === 'employee' && (
                    <div className="space-y-1.5">
                      <label className="field-label">Líder responsável</label>
                      <select className="field-input" value={userForm.manager_id} onChange={(e) => setUserForm((state) => ({ ...state, manager_id: e.target.value }))}>
                        <option value="">Nenhum</option>
                        {managers.data?.map((manager: { id: number; name: string }) => (
                          <option key={manager.id} value={manager.id}>{manager.name}</option>
                        ))}
                      </select>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          <div className={`mt-6 border-t border-[#ece8e8] pt-6 ${userForm.requires_time_tracking ? '' : 'pointer-events-none opacity-45'}`}>
            <div className="text-xs font-semibold uppercase tracking-[0.18em] text-[#026666]">Ponto Remoto e GPS</div>
            <div className="mt-4 space-y-4">
              <label className="flex items-center gap-2 text-sm text-[#191717] cursor-pointer">
                <input 
                  type="checkbox" 
                  checked={userForm.remote_clock_in_enabled} 
                  onChange={(e) => setUserForm(s => ({ ...s, remote_clock_in_enabled: e.target.checked }))} 
                  className="w-4 h-4 text-[#026666] border-[#ece8e8] rounded focus:ring-[#026666]" 
                />
                Permitir marcação de ponto via GPS / Web
              </label>
              {userForm.remote_clock_in_enabled && (
                <div className="pl-6 space-y-4">
                  <div className="space-y-1.5">
                  <label className="field-label">Justificativa da Liberação (Obrigatório)</label>
                  <input 
                    className="field-input" 
                    placeholder="Ex: Colaborador atua em modelo home-office..." 
                    value={userForm.remote_clock_in_justification} 
                    onChange={(e) => setUserForm(s => ({ ...s, remote_clock_in_justification: e.target.value }))} 
                  />
                  </div>
                  <div className="rounded-xl border border-[#cfe3d7] bg-[#f3faf6] p-4">
                    <label className="field-label" htmlFor="remote-work-detail-mode">Detalhamento do trabalho remoto</label>
                    <select id="remote-work-detail-mode" className="field-input mt-2" value={userForm.remote_work_detail_mode} onChange={event => setUserForm(state => ({ ...state, remote_work_detail_mode: event.target.value as RemoteWorkDetailMode }))}>
                      <option value="inherit">Seguir regra da empresa</option>
                      <option value="required">Exigir detalhamento</option>
                      <option value="exempt">Dispensar detalhamento</option>
                    </select>
                    <p className="mt-2 text-xs leading-6 text-[#63816d]">{userForm.remote_work_detail_mode === 'exempt' ? 'Este colaborador registra o ponto remoto sem planejamento, confirmações ou entregas nas novas jornadas.' : userForm.remote_work_detail_mode === 'required' ? 'Este colaborador deverá informar planejamento, confirmações e entregas quando o acompanhamento estiver ativo na empresa.' : remotePolicy.data ? `Padrão atual: ${remotePolicy.data.default_details_required ? 'exigir' : 'dispensar'} detalhamento. A regra da empresa será aplicada automaticamente.` : 'Utiliza o padrão definido em Jornada remota → Regras da empresa.'}</p>
                    {remotePolicy.data && !remotePolicy.data.enabled && <p className="mt-2 text-xs text-[#a4834e]">O acompanhamento está desativado na empresa. Ative-o em Jornada remota para começar a usar estas regras.</p>}
                    <p className="mt-2 text-[11px] text-[#82998a]">Alterações valem para novas jornadas. O histórico e as regras das jornadas já abertas são preservados.</p>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 justify-end gap-3 border-t border-[#e2e5e7] bg-[#fafbfc] px-5 py-3">
          <button onClick={onClose} disabled={saveUser.isPending} className="btn-secondary">
            Cancelar
          </button>
          <button onClick={() => saveUser.mutate()} disabled={saveUser.isPending || !canSaveUser} className="btn-primary">
            {saveUser.isPending ? 'Salvando...' : 'Salvar cadastro'}
          </button>
        </div>
      </div>
    </dialog>
  );
}
