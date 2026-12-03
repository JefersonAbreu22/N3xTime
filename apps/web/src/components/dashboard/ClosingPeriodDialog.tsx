import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CalendarDays, LoaderCircle, LockKeyhole, X } from 'lucide-react';
import { reportsApi, type MonthlyClosingResponse } from '../../services/reportsApi';
import { formatMinutes } from './dashboardUtils';

type ClosingPeriod = MonthlyClosingResponse['data'][number];

export default function ClosingPeriodDialog({ period, mode, onClose, onConfirm }: {
  period: ClosingPeriod; mode: 'close' | 'reopen'; onClose: () => void; onConfirm: (note: string) => Promise<void>;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [note, setNote] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preview = useQuery({ queryKey: ['reports', 'closing-preview', period.periodMonth], queryFn: () => reportsApi.previewMonthlyClosure(period.periodMonth), enabled: mode === 'close', staleTime: 0 });
  useEffect(() => { dialogRef.current?.showModal(); }, []);
  const totals = mode === 'close' ? preview.data?.bankHours : period.snapshot?.bankHours;
  const confirm = async () => {
    setPending(true); setError(null);
    try { await onConfirm(note.trim()); onClose(); }
    catch (failure) { const err = failure as { response?: { data?: { error?: string } } }; setError(err.response?.data?.error ?? 'Não foi possível concluir. Tente novamente.'); }
    finally { setPending(false); }
  };
  return <dialog ref={dialogRef} aria-labelledby="closing-period-title" onCancel={event => { event.preventDefault(); if (!pending) onClose(); }} className="m-auto w-[calc(100%-2rem)] max-w-lg rounded-2xl border border-[#dce6e3] bg-white p-0 text-[#27313c] shadow-2xl backdrop:bg-[#18222b]/50">
    <header className="flex items-start justify-between gap-4 border-b border-[#e6eeeb] px-6 py-5">
      <div><p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-[#026666]"><CalendarDays size={14} />Fechamento de ciclo</p><h2 id="closing-period-title" className="mt-2 text-xl font-semibold">{mode === 'close' ? 'Revisar e fechar período' : 'Reabrir período'}</h2><p className="mt-1 text-sm capitalize text-[#626e7a]">{period.periodLabel}</p></div>
      <button type="button" aria-label="Fechar janela" disabled={pending} onClick={onClose} className="rounded-lg p-2 text-[#626e7a] hover:bg-[#f2f6f4] disabled:opacity-50"><X size={18} /></button>
    </header>
    <div className="max-h-[65dvh] space-y-5 overflow-y-auto px-6 py-5">
      <p className="text-xs leading-6 text-[#626e7a]">{period.periodStart.split('-').reverse().join('/')} a {period.periodEnd.split('-').reverse().join('/')} · Todos os colaboradores da empresa. Os filtros do relatório não limitam o fechamento.</p>
      {mode === 'close' && preview.isPending ? <p role="status" className="flex items-center gap-2 py-4 text-sm"><LoaderCircle size={18} className="animate-spin" />Calculando o período completo…</p> : mode === 'close' && preview.isError ? <div role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Não foi possível consultar os valores.<button type="button" onClick={() => void preview.refetch()} className="ml-2 underline">Tentar novamente</button></div> : totals && <dl className="divide-y divide-[#e6eeeb] rounded-xl border border-[#e6eeeb] px-4">
        {([['Horas trabalhadas', totals.workedMinutesTotal], ['Carga exigida no ciclo', totals.requiredMinutesTotal], ['Horas extras', totals.overtimeMinutes], ['Déficit', totals.deficitMinutes], ['Saldo do ciclo', totals.balanceMinutesTotal]] as const).map(([label, value]) => <div key={label} className="flex items-center justify-between gap-4 py-3 text-sm"><dt className="text-[#626e7a]">{label}</dt><dd className="font-semibold tabular-nums">{formatMinutes(value ?? 0)}</dd></div>)}
      </dl>}
      <p className="flex items-start gap-2 rounded-lg bg-[#f1f7f4] p-3 text-xs leading-6 text-[#315c50]"><LockKeyhole size={16} className="mt-1 shrink-0" />{mode === 'close' ? 'O resultado será congelado. O saldo acumulado segue para o próximo ciclo, sem recalcular este período. Alterações exigirão reabertura.' : 'O período voltará a aceitar ajustes e seus valores poderão ser recalculados. A reabertura ficará registrada na auditoria.'}</p>
      <label className="block text-xs font-medium text-[#414d59]">{mode === 'close' ? 'Observação (opcional)' : 'Motivo da reabertura'}<textarea value={note} onChange={event => setNote(event.target.value)} disabled={pending} maxLength={2000} className="field-input mt-2 min-h-24 w-full" placeholder={mode === 'close' ? 'Contexto do fechamento, se necessário.' : 'Descreva o motivo com pelo menos 5 caracteres.'} /></label>
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-xs leading-6 text-red-800">{error}</p>}
    </div>
    <footer className="flex justify-end gap-3 border-t border-[#e6eeeb] bg-[#fafcfb] px-6 py-4"><button type="button" className="btn-secondary" disabled={pending} onClick={onClose}>Cancelar</button><button type="button" className="btn-primary" disabled={pending || (mode === 'close' ? !preview.isSuccess : note.trim().length < 5)} onClick={() => void confirm()}>{pending && <LoaderCircle size={15} className="animate-spin" />}{mode === 'close' ? 'Confirmar fechamento' : 'Reabrir período'}</button></footer>
  </dialog>;
}
