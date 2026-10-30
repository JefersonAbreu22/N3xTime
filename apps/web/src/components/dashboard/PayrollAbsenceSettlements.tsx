import { useEffect, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { reportsApi } from '../../services/reportsApi';
import { payrollAbsencesApi, type PayrollAbsenceSettlement } from '../../services/payrollAbsencesApi';
import { useAuthStore } from '../../stores/authStore';
import { formatMinutes, todayKey } from './dashboardUtils';
import { createRequestKey } from '../../utils/createRequestKey';

const errorMessage = (error: unknown) =>
  (error as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Não foi possível processar a quitação.';

export default function PayrollAbsenceSettlements({ userId, startDate, endDate }: {
  userId: number; startDate: string; endDate: string;
}) {
  const role = useAuthStore(state => state.user?.role);
  const companyId = useAuthStore(state => state.user?.company.id);
  const dialog = useRef<HTMLDialogElement>(null);
  const reversalDialog = useRef<HTMLDialogElement>(null);
  const [selectedReversal, setSelectedReversal] = useState<PayrollAbsenceSettlement | null>(null);
  const [reversalReason, setReversalReason] = useState('');
  const queryClient = useQueryClient();
  const [selectedDate, setSelectedDate] = useState('');
  const [hours, setHours] = useState('');
  const [payrollMonth, setPayrollMonth] = useState(todayKey().slice(0, 7));
  const [reason, setReason] = useState('');
  const [requestKey, setRequestKey] = useState('');
  const enabled = Boolean(userId && startDate <= endDate);
  const attendance = useQuery({
    queryKey: ['reports', 'payroll-absence-days', companyId, userId, startDate, endDate],
    queryFn: () => reportsApi.attendance({ userId, startDate, endDate }), enabled,
  });
  const history = useQuery({
    queryKey: ['reports', 'payroll-absence-settlements', companyId, userId, startDate, endDate],
    queryFn: () => payrollAbsencesApi.list(userId, startDate, endDate), enabled,
  });
  const days = (attendance.data?.data.find(user => user.userId === userId)?.bankHours.dailyBalances ?? [])
    .filter(day => day.date < todayKey() && day.isAbsence && !day.isJustifiedAbsence);
  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['reports'] }),
      queryClient.invalidateQueries({ queryKey: ['my-point'] }),
    ]);
  };
  const create = useMutation({
    mutationFn: payrollAbsencesApi.create,
    onSuccess: async () => {
      setSelectedDate(''); setReason('');
      toast.success('Desconto em folha registrado.');
      await refresh();
    }, onError: error => toast.error(errorMessage(error)),
  });
  const reverse = useMutation({
    mutationFn: ({ id, reason }: { id: number; reason: string }) => payrollAbsencesApi.reverse(id, reason),
    onSuccess: async () => { setSelectedReversal(null); toast.success('Quitação estornada.'); await refresh(); },
    onError: error => toast.error(errorMessage(error)),
  });
  useEffect(() => {
    const element = dialog.current;
    if (!selectedDate || role !== 'admin' || !element) return;
    element.showModal();
    return () => element.close();
  }, [selectedDate, role]);
  useEffect(() => {
    const element = reversalDialog.current;
    if (!selectedReversal || role !== 'admin' || !element) return;
    element.showModal();
    return () => element.close();
  }, [selectedReversal, role]);

  const openSettlement = (date: string, pendingMinutes: number) => {
    try {
      const key = createRequestKey();
      setRequestKey(key); setReason('');
      setHours(`${Math.floor(pendingMinutes / 60)}:${String(pendingMinutes % 60).padStart(2, '0')}`);
      setSelectedDate(date);
    } catch {
      toast.error('Não foi possível abrir o lançamento. Atualize a página e tente novamente.');
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const match = /^(\d{1,2}):([0-5]\d)$/.exec(hours.trim());
    const minutes = match ? Number(match[1]) * 60 + Number(match[2]) : 0;
    const selected = days.find(day => day.date === selectedDate);
    if (!selected || minutes <= 0 || minutes > Math.max(-selected.balanceMinutes, 0)) {
      toast.error('Informe horas válidas, até o limite pendente da falta (HH:MM).'); return;
    }
    create.mutate({ user_id: userId, absence_date: selectedDate, minutes, payroll_month: payrollMonth, reason, request_key: requestKey });
  };

  return <section className="surface-panel p-5 space-y-5">
    <div>
      <div className="metric-label">Desconto em folha</div>
      <h3 className="mt-2 text-xl font-semibold text-[#191717]">Quitação de faltas sem justificativa</h3>
      <p className="mt-2 text-sm text-[#6e6a6a]">Registre somente horas já descontadas em folha. A falta permanece no histórico e as horas quitadas deixam de compor o saldo pendente.</p>
    </div>
    {attendance.isLoading || history.isLoading ? <p>Carregando faltas e quitações...</p>
      : attendance.isError || history.isError ? <p role="alert" className="text-[#b43737]">Não foi possível carregar as faltas e quitações. Tente atualizar a página.</p>
      : <>
        <div className="overflow-x-auto">
          <table className="data-table">
            <thead><tr><th>Data da falta</th><th>Déficit original</th><th>Descontadas em folha</th><th>Pendente</th><th>Ação</th></tr></thead>
            <tbody>{days.length === 0 ? <tr><td colSpan={5}>Nenhuma falta integral sem justificativa no período selecionado.</td></tr>
              : days.map(day => <tr key={day.date}>
                <td>{new Date(`${day.date}T12:00:00`).toLocaleDateString('pt-BR')}</td>
                <td>{formatMinutes(Math.abs(day.rawBalanceMinutes ?? day.balanceMinutes))}</td>
                <td>{formatMinutes(day.payrollSettledMinutes ?? 0)}</td>
                <td>{day.balanceMinutes < 0 ? formatMinutes(-day.balanceMinutes) : 'Quitada'}</td>
                <td>{role === 'admin' && day.balanceMinutes < 0 && <button type="button" className="btn-secondary" disabled={create.isPending || reverse.isPending}
                  onClick={() => openSettlement(day.date, -day.balanceMinutes)}>Registrar desconto</button>}</td>
              </tr>)}</tbody>
          </table>
        </div>
        {selectedDate && role === 'admin' && createPortal(<dialog ref={dialog} aria-labelledby="payroll-settlement-title"
          className="m-auto max-h-[90vh] w-[calc(100%-2rem)] max-w-xl overflow-y-auto rounded-2xl border-0 bg-white p-6 shadow-2xl backdrop:bg-black/60"
          onCancel={event => { if (create.isPending) event.preventDefault(); else setSelectedDate(''); }}>
          <form onSubmit={submit} className="space-y-4">
          <h3 id="payroll-settlement-title" className="text-xl font-semibold">Registrar desconto da falta de {new Date(`${selectedDate}T12:00:00`).toLocaleDateString('pt-BR')}</h3>
          <p className="text-sm text-[#6e6a6a]">Confirme as horas efetivamente descontadas em folha. A falta permanece no histórico.</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="field-label">Horas descontadas (HH:MM)<input autoFocus className="field-input" value={hours} onChange={event => setHours(event.target.value)} placeholder="08:00" required /></label>
            <label className="field-label">Competência da folha<input type="month" className="field-input" value={payrollMonth} min={selectedDate.slice(0, 7)} max={todayKey().slice(0, 7)} onChange={event => setPayrollMonth(event.target.value)} required /></label>
          </div>
          <label className="field-label">Referência ou observação do desconto<textarea className="field-input" value={reason} onChange={event => setReason(event.target.value)} minLength={5} maxLength={1000} required /></label>
          <div className="flex flex-wrap gap-3">
            <button type="submit" className="btn-primary" disabled={create.isPending || reverse.isPending}>{create.isPending ? 'Registrando...' : 'Confirmar desconto realizado'}</button>
            <button type="button" className="btn-secondary" onClick={() => setSelectedDate('')} disabled={create.isPending}>Cancelar</button>
          </div>
          </form>
        </dialog>, document.body)}
        {selectedReversal && role === 'admin' && createPortal(<dialog ref={reversalDialog} aria-labelledby="payroll-reversal-title"
          className="m-auto max-h-[90vh] w-[calc(100%-2rem)] max-w-xl overflow-y-auto rounded-2xl border-0 bg-white p-6 shadow-2xl backdrop:bg-black/60"
          onCancel={event => { if (reverse.isPending) event.preventDefault(); else setSelectedReversal(null); }}>
          <form className="space-y-4" onSubmit={event => {
            event.preventDefault();
            if (reversalReason.trim().length < 5) { toast.error('Informe um motivo com pelo menos 5 caracteres.'); return; }
            reverse.mutate({ id: selectedReversal.id, reason: reversalReason.trim() });
          }}>
            <h3 id="payroll-reversal-title" className="text-xl font-semibold">Estornar quitação</h3>
            <p className="text-sm text-[#6e6a6a]">Falta em {new Date(`${selectedReversal.absence_date}T12:00:00`).toLocaleDateString('pt-BR')} · {formatMinutes(selectedReversal.minutes)}. O saldo pendente será recalculado e o lançamento permanecerá no histórico.</p>
            <label className="field-label">Motivo do estorno<textarea autoFocus className="field-input" value={reversalReason} onChange={event => setReversalReason(event.target.value)} minLength={5} maxLength={1000} required /></label>
            <div className="flex flex-wrap gap-3">
              <button type="submit" className="btn-primary" disabled={reverse.isPending}>{reverse.isPending ? 'Estornando...' : 'Confirmar estorno'}</button>
              <button type="button" className="btn-secondary" disabled={reverse.isPending} onClick={() => setSelectedReversal(null)}>Cancelar</button>
            </div>
          </form>
        </dialog>, document.body)}
        {(history.data?.data.length ?? 0) > 0 && <div className="space-y-3">
          <h4 className="font-semibold">Histórico de descontos em folha</h4>
          {history.data?.data.map(item => <div key={item.id} className="surface-muted p-4 text-sm space-y-1">
            <p className="font-semibold">Falta em {new Date(`${item.absence_date}T12:00:00`).toLocaleDateString('pt-BR')} · {formatMinutes(item.minutes)} · Folha {item.payroll_month} · {item.reversed_at ? 'Estornada' : 'Registrada'}</p>
            <p>{item.reason}</p>
            <p className="text-[#6e6a6a]">Registrado por {item.created_by_name ?? 'Administrador'} em {new Date(item.created_at).toLocaleString('pt-BR')}</p>
            {item.reversed_at ? <p>Estorno por {item.reversed_by_name ?? 'Administrador'} em {new Date(item.reversed_at).toLocaleString('pt-BR')}: {item.reversal_reason}</p>
              : role === 'admin' && <button type="button" className="btn-secondary" disabled={reverse.isPending || create.isPending} onClick={() => {
                setReversalReason(''); setSelectedReversal(item);
              }}>Estornar quitação</button>}
          </div>)}
        </div>}
      </>}
  </section>;
}
