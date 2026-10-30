import type { RemoteWorkSession } from '../../../services/remoteWorkApi';

export const remoteWorkError = (error: unknown) => (error as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Não foi possível salvar. Tente novamente.';
export const remoteTime = (value?: string | null) => value ? new Date(value).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' }) : '—';
export const remoteDate = (value: string) => new Date(`${value}T12:00:00`).toLocaleDateString('pt-BR');
export const remoteReviewLabels = { pending: 'A conferir', clarification_requested: 'Esclarecimento solicitado', replied: 'Esclarecimento respondido', reviewed: 'Conferida pela gestão' };
export const remoteClockLabels = { working: 'Jornada em andamento', paused: 'Em intervalo', ended: 'Ponto encerrado', unavailable: 'Marcação para conferir' };
export function remoteConfirmationProgress(session: Pick<RemoteWorkSession, 'check_ins'>) {
  const required = session.check_ins.filter(item => ['due', 'missed', 'answered', 'answered_late'].includes(item.state)).length;
  const answered = session.check_ins.filter(item => ['answered', 'answered_late'].includes(item.state)).length;
  return { required, answered };
}

