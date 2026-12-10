import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, FileSpreadsheet, RefreshCw } from 'lucide-react';
import toast from 'react-hot-toast';
import { emailApi, type DailyAttendanceEmailLog } from '../../services/emailApi';
import { useAuthStore } from '../../stores/authStore';

const statusLabels: Record<DailyAttendanceEmailLog['status'], string> = {
  pending: 'Na fila', sending: 'Enviando', sent: 'Aceito pelo SMTP', failed: 'Falha no envio', uncertain: 'Requer conferência', skipped: 'Não enviado',
};
const formatTime = (value: string | null) => value ? new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short', timeStyle: 'short' }).format(new Date(value)) : '—';

export default function DailyAttendanceEmailPanel() {
  const companyId = useAuthStore(state => state.user?.company.id);
  const [date, setDate] = useState('');
  const [uncertainId, setUncertainId] = useState<number | null>(null);
  const queryClient = useQueryClient();
  const history = useQuery({ queryKey: ['email', 'daily-attendance', companyId, date], queryFn: () => emailApi.dailyAttendance(date || undefined), refetchInterval: 60_000 });
  const retry = useMutation({
    mutationFn: ({ id, acknowledge }: { id: number; acknowledge: boolean }) => emailApi.retryDailyAttendance(id, acknowledge),
    onSuccess: response => { setUncertainId(null); if (response.data.status === 'sent') toast.success(response.message); else toast(response.message); void queryClient.invalidateQueries({ queryKey: ['email', 'daily-attendance'] }); },
    onError: (error: unknown) => { const err = error as { response?: { data?: { error?: string } } }; toast.error(err.response?.data?.error ?? 'Não foi possível repetir o envio.'); void history.refetch(); },
  });
  const settings = history.data;
  return <section className="surface-panel overflow-hidden">
    <div className="border-b border-[#e2eae6] bg-[#f3f8f5] p-5 sm:p-6">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
        <div><p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.16em] text-[#026666]"><CalendarClock size={17} />Rotina da liderança</p><h2 className="mt-2 text-xl font-semibold tracking-tight text-[#27313c]">Ponto diário da equipe</h2><p className="mt-2 max-w-3xl text-sm leading-6 text-[#626e7a]">Todos os dias, às <strong className="font-semibold text-[#27313c]">22h30, horário de Brasília</strong>, cada líder recebe as marcações da sua equipe no e-mail do perfil.</p></div>
        <span className={`w-fit rounded-full border px-3 py-1 text-xs font-medium ${!settings ? 'border-[#dce6e3] text-[#626e7a]' : settings.enabled && settings.smtpConfigured ? 'border-[#bddbd0] bg-[#e7f3ed] text-[#24624e]' : 'border-amber-200 bg-amber-50 text-amber-900'}`}>{!settings ? 'Consultando' : !settings.enabled ? 'Desabilitado no servidor' : !settings.smtpConfigured ? 'SMTP pendente' : 'Agendamento ativo'}</span>
      </div>
      <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-xs text-[#56716c]"><span className="inline-flex items-center gap-1.5"><FileSpreadsheet size={15} />Tabela no e-mail + arquivo XLSX</span><span>Uma linha por colaborador e dia</span><span>Saldo do dia e justificativas aprovadas</span><span>Inclui colaboradores sem marcações</span></div>
      {settings && <p className="mt-3 text-xs leading-5 text-[#626e7a]">Remetente: {settings.from ?? 'Não configurado'} · Até {settings.maxAutomaticAttempts} tentativas automáticas, com {settings.retryMinutes} minutos de intervalo.</p>}
    </div>
    <div className="p-5 sm:p-6">
      <div className="flex flex-wrap items-end justify-between gap-3"><div><h3 className="text-sm font-semibold text-[#27313c]">Envios por líder</h3><p className="mt-1 text-xs leading-5 text-[#626e7a]">Apenas colaboradores sob a responsabilidade do líder, respeitando sua permissão de consultar pontos. Os envios confirmados não são repetidos automaticamente.</p></div><div className="flex items-end gap-2"><label className="block text-xs font-medium text-[#626e7a]">Data do relatório<input aria-label="Filtrar relatórios por data" type="date" value={date} onChange={event => setDate(event.target.value)} className="field-input mt-1 min-h-10" /></label>{date && <button type="button" className="btn-ghost" onClick={() => setDate('')}>Limpar</button>}<button type="button" className="btn-secondary min-h-10" disabled={history.isFetching} onClick={() => void history.refetch()} aria-label="Atualizar relatórios diários"><RefreshCw size={16} className={history.isFetching ? 'animate-spin' : ''} /></button></div></div>
      {history.isPending ? <p role="status" className="py-10 text-center text-sm text-[#626e7a]">Consultando o histórico de relatórios…</p> : history.isError ? <div role="alert" className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">Não foi possível consultar os relatórios diários.<button type="button" className="ml-2 underline" onClick={() => void history.refetch()}>Tentar novamente</button></div> : <div className="mt-4 overflow-x-auto rounded-xl border border-[#e2eae6]"><table className="data-table min-w-[940px]"><thead><tr><th>Dia / líder</th><th>Destinatário</th><th>Equipe</th><th>Situação</th><th>Última tentativa</th><th>Detalhes</th><th>Ação</th></tr></thead><tbody>
        {settings?.logs.map(log => <tr key={log.id}>
          <td><p className="font-medium text-[#27313c]">{log.leader?.name ?? `Líder #${log.leader_id}`}</p><p className="mt-1 text-xs text-[#626e7a]">{log.report_date.split('-').reverse().join('/')}</p></td>
          <td className="max-w-56 break-words">{log.recipient ?? 'Consultar perfil do líder'}</td>
          <td className="text-xs">{log.employee_count} colaborador(es)<br /><span className="text-[#626e7a]">{log.no_marks_count} sem marcações</span></td>
          <td><span className={`text-xs font-medium ${log.status === 'sent' ? 'text-[#24624e]' : ['failed', 'uncertain'].includes(log.status) ? 'text-amber-800' : 'text-[#626e7a]'}`}>{statusLabels[log.status]}</span><p className="mt-1 text-xs text-[#626e7a]">{log.attempt_count} tentativa(s)</p></td>
          <td className="whitespace-nowrap text-xs">{formatTime(log.attempted_at)}{log.next_attempt_at && <p className="mt-1 text-[#626e7a]">Próxima: {formatTime(log.next_attempt_at)}</p>}</td>
          <td className="max-w-xs whitespace-normal break-words text-xs leading-5">{log.error_message ?? log.smtp_response ?? 'Aguardando processamento.'}</td>
          <td>{['failed', 'uncertain'].includes(log.status) && settings.enabled && <button type="button" className="btn-secondary whitespace-nowrap !text-xs" disabled={retry.isPending} onClick={() => log.status === 'uncertain' ? setUncertainId(log.id) : retry.mutate({ id: log.id, acknowledge: false })}>Tentar novamente</button>}</td>
        </tr>)}
        {!settings?.logs.length && <tr><td colSpan={7} className="py-10 text-center text-sm text-[#626e7a]">Nenhum envio para este filtro. Os relatórios aparecem às 22h30 para os líderes com equipe habilitada.</td></tr>}
      </tbody></table></div>}
      {uncertainId !== null && <div role="alert" className="mt-4 flex flex-col justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 sm:flex-row sm:items-center"><p className="max-w-2xl text-xs leading-6 text-amber-900">O SMTP pode ter aceitado este e-mail antes de a execução ser interrompida. Confira com o destinatário: repetir a tentativa pode gerar uma cópia.</p><div className="flex shrink-0 gap-2"><button type="button" className="btn-secondary" disabled={retry.isPending} onClick={() => setUncertainId(null)}>Cancelar</button><button type="button" className="btn-primary" disabled={retry.isPending} onClick={() => retry.mutate({ id: uncertainId, acknowledge: true })}>Confirmar nova tentativa</button></div></div>}
    </div>
  </section>;
}
