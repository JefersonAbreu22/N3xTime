import { ArrowRight, CheckCheck, ClipboardList, ListChecks, PackageCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { RemoteWorkSession } from '../../../services/remoteWorkApi';
import { remoteConfirmationProgress } from './remoteWorkUtils';
import { getRemoteWorkReminder } from './remoteWorkNotifications';

export default function RemoteWorkJourneyProgress({ session }: { session: RemoteWorkSession }) {
  const reminder = getRemoteWorkReminder(session);
  const { answered, required } = remoteConfirmationProgress(session);
  const steps = [
    { label: 'Planejar', detail: session.plan ? 'Planejamento registrado' : 'Conte o que pretende realizar', complete: Boolean(session.plan), icon: ClipboardList },
    { label: 'Confirmar', detail: session.clock_state === 'paused' ? 'Contagem pausada no almoço' : `${answered} de ${required} respostas registradas`, complete: (required > 0 || session.clock_state === 'ended') && answered >= required, icon: ListChecks },
    { label: 'Compartilhar', detail: session.submitted_at ? 'Entregas registradas' : 'Reúna as entregas e impedimentos', complete: Boolean(session.submitted_at), icon: PackageCheck },
  ];
  return <section className="rw-progress overflow-hidden rounded-lg border border-[#e2e6e9] bg-[#fafbfc]" aria-label="Etapas da sua jornada">
    <div className="grid gap-px bg-[#e2e6e9] sm:grid-cols-3">{steps.map((step, index) => <div key={step.label} className="flex items-start gap-3 bg-[#fafbfc] p-4"><span className={`rounded-xl p-2 ${step.complete ? 'bg-[#dfeee4] text-[#348063]' : 'bg-white text-[#626e7a]'}`}>{step.complete ? <CheckCheck size={17} /> : <step.icon size={17} />}</span><div><strong className="text-xs font-semibold text-[#27313c]">{index + 1}. {step.label}</strong><p className="mt-1 text-[11px] leading-5 text-[#626e7a]">{step.detail}</p></div></div>)}</div>
    <div className="flex flex-wrap items-center justify-between gap-3 p-4"><p className="text-xs leading-6 text-[#626e7a]">{session.clock_state === 'unavailable' ? 'Confira as marcações desta jornada com a gestão.' : session.clock_state === 'paused' ? 'Bom intervalo! As confirmações continuam quando você registrar o retorno.' : reminder ? reminder.title : session.clock_state === 'ended' ? 'Seus registros estão reunidos para a conferência da gestão.' : 'Tudo em dia por aqui. A próxima confirmação aparecerá no horário previsto.'}</p>{reminder && <Link className="inline-flex items-center gap-2 text-xs font-semibold text-[#117c72]" to={reminder.href}>{reminder.label}<ArrowRight size={14} /></Link>}</div>
  </section>;
}
