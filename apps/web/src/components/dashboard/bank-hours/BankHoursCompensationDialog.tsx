import { useId, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CalendarCheck2, LoaderCircle, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { bankHoursCompensationsApi, bankHoursCompensationError, type BankHoursLeaveInput } from '../../../services/bankHoursCompensationsApi';
import { useAuthStore } from '../../../stores/authStore';
import { createRequestKey } from '../../../utils/createRequestKey';
import { bankHoursLeaveMode, bankHoursToday } from '../../../utils/bankHoursLeave';
import { formatMinutes } from '../dashboardUtils';

export default function BankHoursCompensationDialog({ userId, userName, onClose }: { userId: number; userName: string; onClose: () => void }) {
  const id = useId();
  const companyId = useAuthStore(state => state.user?.company.id);
  const client = useQueryClient();
  const [date, setDate] = useState(bankHoursToday());
  const [mode, setMode] = useState<BankHoursLeaveInput['mode']>('full_day');
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [reason, setReason] = useState('');
  const operation = useRef<{ signature: string; key: string } | null>(null);
  const input: BankHoursLeaveInput = { user_id: userId, leave_date: date, mode, ...(mode !== 'full_day' ? { start_time: start, end_time: end } : {}) };
  const ready = Boolean(date && (mode === 'full_day' || /^\d{2}:\d{2}$/.test(start) && /^\d{2}:\d{2}$/.test(end) && end > start));
  const preview = useQuery({ queryKey: ['reports', 'bank-hours-preview', companyId, input], queryFn: () => bankHoursCompensationsApi.preview(input), enabled: ready, retry: false });
  const mutation = useMutation({ mutationFn: bankHoursCompensationsApi.create, onSuccess: async result => {
    toast.success(result.message);
    await Promise.all([client.invalidateQueries({ queryKey: ['reports'] }), client.invalidateQueries({ queryKey: ['my-point'] }), client.invalidateQueries({ queryKey: ['overview'] })]);
    onClose();
  } });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (mutation.isPending || !preview.data?.canConfirm || preview.isFetching || preview.isError || reason.trim().length < 5) return;
    const payload = { ...input, reason: reason.trim() };
    const signature = JSON.stringify(payload);
    try {
      const key = operation.current?.signature === signature ? operation.current.key : createRequestKey();
      operation.current = { signature, key };
      mutation.mutate({ ...payload, request_key: key });
    } catch { toast.error('Não foi possível preparar o lançamento. Atualize a página.'); }
  };
  const data = preview.data;
  return createPortal(<dialog ref={node => { if (node && !node.open) node.showModal(); }} aria-labelledby={`${id}-title`} onClose={onClose}
    onCancel={event => { if (mutation.isPending) event.preventDefault(); }}
    className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%_-_2rem)] max-w-xl flex-col overflow-hidden rounded-xl border border-[#dfe4e8] bg-white p-0 text-[#27313c] shadow-xl open:flex backdrop:bg-black/55">
    <header className="flex shrink-0 items-start justify-between gap-4 border-b border-[#e2e6e9] px-5 py-4 sm:px-6">
      <div className="min-w-0"><p className="flex items-center gap-2 text-xs font-medium text-[#026666]"><CalendarCheck2 size={15} />Banco de horas</p><h2 id={`${id}-title`} className="mt-1 text-lg font-semibold tracking-tight">Atribuir folga compensatória</h2><p className="mt-1 break-words text-sm text-[#626e7a]">{userName}</p></div>
      <button type="button" aria-label="Fechar folga compensatória" disabled={mutation.isPending} onClick={onClose} className="btn-ghost shrink-0"><X size={18} /></button>
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-5 sm:px-6">
      <form id={id} onSubmit={submit} className="space-y-5">
        <fieldset disabled={mutation.isPending} className="min-w-0 space-y-5 disabled:opacity-60">
          <label className="block text-xs font-medium">Data da compensação<input type="date" className="field-input mt-2 min-w-0" value={date} min="1900-01-01" onChange={event => setDate(event.target.value)} required /></label>
          <fieldset><legend className="mb-2 text-xs font-medium">Como o saldo será utilizado?</legend><div className="grid gap-2 sm:grid-cols-3">{(['full_day', 'half_day', 'hours'] as const).map(value => <label key={value} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-3 text-xs transition-colors ${mode === value ? 'border-[#026666] bg-[#edf7f5] text-[#026666]' : 'border-[#dfe4e8] text-[#626e7a] hover:bg-[#f8faf9]'}`}><input type="radio" name={`${id}-mode`} checked={mode === value} onChange={() => setMode(value)} className="accent-[#026666]" />{bankHoursLeaveMode(value)}</label>)}</div></fieldset>
          {mode !== 'full_day' && <div><div className="grid grid-cols-2 gap-3"><label className="block text-xs font-medium">Das<input type="time" className="field-input mt-2 min-w-0" value={start} onChange={event => setStart(event.target.value)} required /></label><label className="block text-xs font-medium">Até<input type="time" className="field-input mt-2 min-w-0" value={end} onChange={event => setEnd(event.target.value)} required /></label></div><p className="mt-2 text-xs leading-5 text-[#626e7a]">{mode === 'half_day' ? 'Informe o período combinado. Será descontada metade da carga prevista da data, sem contar o almoço como hora de trabalho.' : 'Informe apenas horas de expediente. Se houver intervalo de almoço, registre os trechos separadamente.'}</p></div>}
          <label className="block text-xs font-medium">Motivo e combinação da folga<textarea className="field-input mt-2 min-h-24 resize-y" value={reason} onChange={event => setReason(event.target.value)} minLength={5} maxLength={1000} placeholder="Ex.: compensação do saldo acumulado, combinada para o período da tarde." required /></label>
        </fieldset>
        {!ready ? <p className="text-xs leading-5 text-[#626e7a]">Escolha a data e, para a folga por horas, o intervalo.</p> : preview.isPending ? <p role="status" className="flex items-center gap-2 text-xs text-[#626e7a]"><LoaderCircle size={15} className="animate-spin" />Conferindo escala e saldo disponível…</p> : preview.isError ? <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-6 text-amber-900">{bankHoursCompensationError(preview.error)}<button type="button" onClick={() => void preview.refetch()} className="mt-2 block font-medium underline">Atualizar consulta</button></div> : data && <div className="rounded-lg border border-[#dbe6e2] bg-[#f6f9f7] p-4">
          <div className="flex items-center justify-between gap-3 text-xs"><span className="text-[#626e7a]">Saldo disponível para esta data</span><strong className="tabular-nums">{formatMinutes(data.availableMinutes)}</strong></div>
          <div className="my-3 flex items-center justify-between gap-3 border-y border-[#dbe6e2] py-3"><span className="text-sm font-medium">Horas da folga</span><strong className="text-lg tabular-nums text-[#026666]">{formatMinutes(data.minutes)}</strong></div>
          <div className="flex items-center justify-between gap-3 text-xs"><span className="text-[#626e7a]">Disponível após a autorização</span><strong className={`tabular-nums ${data.remainingMinutes < 0 ? 'text-[#b43737]' : ''}`}>{formatMinutes(data.remainingMinutes)}</strong></div>
          <p className="mt-3 text-xs leading-5 text-[#626e7a]">Saldo apurado até {new Date(`${data.balanceDate}T12:00:00`).toLocaleDateString('pt-BR')}. Reservas consideradas: {formatMinutes(data.reservedMinutes)}.</p>
          {!data.canConfirm && <p role="alert" className="mt-2 text-xs font-medium text-[#b43737]">Saldo insuficiente. Reduza o período de compensação.</p>}
        </div>}
        <p className="text-xs leading-5 text-[#626e7a]">Folgas futuras reservam o saldo. Na data da folga, o uso aparece no banco de horas, no espelho e no histórico. As marcações do período trabalhado devem ser feitas normalmente.</p>
        {mutation.isError && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs leading-6 text-red-800">{bankHoursCompensationError(mutation.error)}</p>}
      </form>
    </div>
    <footer className="flex shrink-0 flex-col-reverse gap-3 border-t border-[#e2e6e9] bg-[#fafbfc] px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
      <button type="button" className="btn-ghost" disabled={mutation.isPending} onClick={onClose}>Cancelar</button>
      <button type="submit" form={id} className="btn-primary min-h-11 !rounded-md !text-[13px]" disabled={mutation.isPending || !ready || !data?.canConfirm || preview.isFetching || preview.isError || reason.trim().length < 5}>{mutation.isPending ? <LoaderCircle size={15} className="animate-spin" /> : <ArrowRight size={15} />}{mutation.isPending ? 'Registrando…' : 'Confirmar compensação'}</button>
    </footer>
  </dialog>, document.body);
}
