import { useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarCheck2, Plus, RotateCcw, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { bankHoursCompensationsApi, bankHoursCompensationError, type BankHoursCompensation } from '../../../services/bankHoursCompensationsApi';
import { useAuthStore } from '../../../stores/authStore';
import { bankHoursLeaveMode, bankHoursToday } from '../../../utils/bankHoursLeave';
import { formatMinutes } from '../dashboardUtils';
import BankHoursCompensationDialog from './BankHoursCompensationDialog';

export default function BankHoursCompensations({ userId, userName, startDate, endDate, readOnly = false }: {
  userId: number; userName: string; startDate: string; endDate: string; readOnly?: boolean;
}) {
  const id = useId();
  const companyId = useAuthStore(state => state.user?.company.id);
  const client = useQueryClient();
  const [upcoming, setUpcoming] = useState(false);
  const [creating, setCreating] = useState(false);
  const [reversal, setReversal] = useState<BankHoursCompensation | null>(null);
  const [reason, setReason] = useState('');
  const today = bankHoursToday();
  const futureEnd = new Date(`${today}T12:00:00Z`); futureEnd.setUTCDate(futureEnd.getUTCDate() + 365);
  const start = upcoming ? today : startDate;
  const end = upcoming ? futureEnd.toISOString().slice(0, 10) : endDate;
  const history = useQuery({ queryKey: ['reports', 'bank-hours-leaves', companyId, userId, start, end],
    queryFn: () => bankHoursCompensationsApi.list(userId, start, end), enabled: Boolean(userId && start && end && start <= end),
  });
  const canManage = !readOnly && history.data?.canManage;
  const reverse = useMutation({ mutationFn: ({ rowId, reason }: { rowId: number; reason: string }) => bankHoursCompensationsApi.reverse(rowId, reason), onSuccess: async result => {
    toast.success(result.message); setReversal(null);
    await Promise.all([client.invalidateQueries({ queryKey: ['reports'] }), client.invalidateQueries({ queryKey: ['my-point'] }), client.invalidateQueries({ queryKey: ['overview'] })]);
  } });
  return <section className="overflow-hidden rounded-xl border border-[#dfe4e8] bg-white text-[#27313c]">
    <header className="flex flex-wrap items-start justify-between gap-4 border-b border-[#e2e6e9] px-5 py-4">
      <div className="min-w-0"><h3 className="flex items-center gap-2 text-base font-semibold tracking-tight"><CalendarCheck2 size={18} className="shrink-0 text-[#026666]" />Folgas pelo banco de horas</h3><p className="mt-1 text-xs leading-5 text-[#626e7a]">Compensações utilizadas, agendadas e canceladas de {userName}.</p></div>
      {canManage && <button type="button" className="btn-secondary !rounded-md !text-xs" onClick={() => setCreating(true)}><Plus size={14} />Atribuir folga</button>}
    </header>
    <div className="flex flex-wrap items-center gap-2 border-b border-[#e2e6e9] px-5 py-3 text-xs" role="group" aria-label="Período das compensações">
      <button type="button" aria-pressed={!upcoming} onClick={() => setUpcoming(false)} className={`rounded-md px-3 py-2 ${!upcoming ? 'bg-[#edf7f5] font-medium text-[#026666]' : 'text-[#626e7a] hover:bg-[#f4f6f5]'}`}>Período selecionado</button>
      <button type="button" aria-pressed={upcoming} onClick={() => setUpcoming(true)} className={`rounded-md px-3 py-2 ${upcoming ? 'bg-[#edf7f5] font-medium text-[#026666]' : 'text-[#626e7a] hover:bg-[#f4f6f5]'}`}>Próximas folgas</button>
    </div>
    {start > end ? <p className="px-5 py-6 text-sm text-[#626e7a]">Selecione um período válido.</p> : history.isPending ? <p role="status" className="px-5 py-6 text-sm text-[#626e7a]">Carregando compensações…</p> : history.isError ? <p role="alert" className="px-5 py-6 text-sm text-[#b43737]">{bankHoursCompensationError(history.error)} <button type="button" onClick={() => void history.refetch()} className="underline">Tentar novamente</button></p> : !history.data?.data.length ? <p className="px-5 py-6 text-sm text-[#626e7a]">Nenhuma folga compensatória {upcoming ? 'agendada para os próximos dias' : 'neste período'}.</p> : <ul className="divide-y divide-[#e2e6e9]">{history.data.data.map(row => <li key={row.id} className="px-5 py-4">
      <div className="flex flex-wrap items-start justify-between gap-3"><div><div className="flex flex-wrap items-center gap-2"><strong className="text-sm tabular-nums">{new Date(`${row.leave_date}T12:00:00`).toLocaleDateString('pt-BR')}</strong><span className={`rounded-md px-2 py-1 text-[11px] font-medium ${row.reversed_at ? 'bg-[#f0f2f4] text-[#626e7a]' : row.leave_date > today ? 'bg-[#eff4fa] text-[#48657f]' : 'bg-[#edf7f5] text-[#026666]'}`}>{row.reversed_at ? 'Cancelada' : row.leave_date > today ? 'Saldo reservado' : 'Compensação registrada'}</span></div><p className="mt-1 text-xs text-[#626e7a]">{bankHoursLeaveMode(row.mode)}{row.start_time && row.end_time ? ` · ${row.start_time} às ${row.end_time}` : ''}</p></div><strong className={`text-base tabular-nums ${row.reversed_at ? 'text-[#87909a] line-through' : 'text-[#026666]'}`}>{formatMinutes(row.minutes)}</strong></div>
      <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-6">{row.reason}</p>
      <p className="mt-2 text-xs leading-5 text-[#626e7a]">Autorizada por {row.created_by_name || 'Gestão'} em {new Date(row.created_at).toLocaleString('pt-BR')}. Disponível no lançamento: {formatMinutes(row.available_before)} → {formatMinutes(row.available_after)}.</p>
      {row.reversed_at ? <p className="mt-2 whitespace-pre-wrap break-words text-xs leading-5 text-[#626e7a]">Cancelada por {row.reversed_by_name || 'Gestão'} em {new Date(row.reversed_at).toLocaleString('pt-BR')}: {row.reversal_reason}</p> : canManage && <button type="button" onClick={() => { setReason(''); reverse.reset(); setReversal(row); }} className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-[#626e7a] underline-offset-4 hover:text-[#b43737] hover:underline"><RotateCcw size={13} />Cancelar compensação</button>}
    </li>)}</ul>}
    {creating && <BankHoursCompensationDialog userId={userId} userName={userName} onClose={() => setCreating(false)} />}
    {reversal && createPortal(<dialog ref={node => { if (node && !node.open) node.showModal(); }} onClose={() => setReversal(null)} onCancel={event => { if (reverse.isPending) event.preventDefault(); }} aria-labelledby={id}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%_-_2rem)] max-w-lg overflow-y-auto rounded-xl border border-[#dfe4e8] bg-white p-5 shadow-xl backdrop:bg-black/55 sm:p-6">
      <div className="flex items-start justify-between gap-3"><h3 id={id} className="text-lg font-semibold">Cancelar folga compensatória</h3><button type="button" aria-label="Fechar cancelamento" disabled={reverse.isPending} onClick={() => setReversal(null)} className="btn-ghost"><X size={18} /></button></div>
      <p className="mt-3 text-sm leading-6 text-[#626e7a]">Folga de {formatMinutes(reversal.minutes)} em {new Date(`${reversal.leave_date}T12:00:00`).toLocaleDateString('pt-BR')}. O saldo e a jornada serão recalculados. O lançamento e as marcações continuam no histórico.</p>
      <form className="mt-5 space-y-4" onSubmit={event => { event.preventDefault(); if (!reverse.isPending && reason.trim().length >= 5) reverse.mutate({ rowId: reversal.id, reason: reason.trim() }); }}>
        <label className="block text-xs font-medium">Motivo do cancelamento<textarea className="field-input mt-2 min-h-24" value={reason} onChange={event => setReason(event.target.value)} disabled={reverse.isPending} minLength={5} maxLength={1000} required /></label>
        {reverse.isError && <p role="alert" className="text-xs text-[#b43737]">{bankHoursCompensationError(reverse.error)}</p>}
        <div className="flex flex-wrap gap-3"><button type="submit" className="btn-primary" disabled={reverse.isPending || reason.trim().length < 5}>{reverse.isPending ? 'Cancelando…' : 'Confirmar cancelamento'}</button><button type="button" className="btn-secondary" disabled={reverse.isPending} onClick={() => setReversal(null)}>Voltar</button></div>
      </form>
    </dialog>, document.body)}
  </section>;
}
