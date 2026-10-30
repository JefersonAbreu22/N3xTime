import type { RemoteCheckIn, RemoteWorkSession } from '../../../services/remoteWorkApi';
import { RemoteCheckInForm } from './RemoteWorkForms';
import RemoteWorkPrints from './RemoteWorkPrints';
import { remoteTime } from './remoteWorkUtils';

const labels: Record<RemoteCheckIn['state'], string> = {
  scheduled: 'Próxima confirmação', paused: 'Pausada no intervalo', due: 'Aguardando resposta', missed: 'Fora do prazo',
  answered: 'Respondida no prazo', answered_late: 'Respondida com atraso', cancelled: 'Dispensada pela saída',
};

export default function RemoteWorkCheckInList({ session, owner }: { session: RemoteWorkSession; owner: boolean }) {
  const needsAnswer = (checkIn: RemoteCheckIn) => checkIn.state === 'due' || checkIn.state === 'missed';
  const ordered = owner ? [...session.check_ins].sort((a, b) => Number(needsAnswer(b)) - Number(needsAnswer(a)) || a.ordinal - b.ordinal) : session.check_ins;
  return <div className="rw-check-list">{ordered.map(checkIn => {
    const pending = checkIn.state === 'due' || checkIn.state === 'missed';
    const heading = <><span><strong>Confirmação {checkIn.ordinal}</strong><small>{checkIn.due_at ? `${remoteTime(checkIn.due_at)}${checkIn.expires_at ? ` até ${remoteTime(checkIn.expires_at)}` : ''}` : checkIn.state === 'cancelled' ? 'Não exigida nesta jornada' : 'Horário ajustado após o intervalo'}</small></span><span className="rw-check-state">{labels[checkIn.state]}</span></>;
    const content = <div className="rw-check-content">
      {checkIn.activity && <p>{checkIn.activity}</p>}
      {checkIn.responded_at && <p className="rw-check-note">Recebida em {new Date(checkIn.responded_at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}</p>}
      {checkIn.explanation && <p className="rw-check-context">Contexto: {checkIn.explanation}</p>}
      <RemoteWorkPrints files={(session.attachments ?? []).filter(file => file.check_in_id === checkIn.id)} />
      {owner && pending && <RemoteCheckInForm session={session} checkIn={checkIn} />}
      {!pending && !checkIn.responded_at && <p>{checkIn.state === 'cancelled' ? 'Não há resposta a enviar.' : checkIn.state === 'paused' ? 'A contagem continua depois do retorno do almoço.' : 'O formulário será liberado no horário da confirmação.'}</p>}
    </div>;
    return pending ? <article id={`remote-check-in-${checkIn.id}`} key={checkIn.id} className={`rw-check is-${checkIn.state}`}><div className="rw-check-heading">{heading}</div>{content}</article> : <details id={`remote-check-in-${checkIn.id}`} key={checkIn.id} className={`rw-check is-${checkIn.state}`}><summary className="rw-check-heading">{heading}</summary>{content}</details>;
  })}{!session.check_ins.length && <p className="text-xs text-[#626e7a]">Nenhuma confirmação exigida nesta jornada.</p>}</div>;
}
