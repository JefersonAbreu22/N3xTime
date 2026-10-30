import { useId, useState } from 'react';
import { LoaderCircle, Send, X } from 'lucide-react';
import type { RemoteWorkSession } from '../../../services/remoteWorkApi';
import { RemoteWorkContentForm } from './RemoteWorkForms';

export default function RemoteWorkFollowUpDialog({ session, kind, onClose, initialBody, initialFiles }: { session: RemoteWorkSession; kind: 'plan' | 'delivery'; onClose: () => void; initialBody?: string; initialFiles?: File[] }) {
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  return <dialog ref={node => { if (node && !node.open) node.showModal(); }} onClose={onClose} onCancel={event => { if (busy) event.preventDefault(); }} aria-labelledby={titleId} className="remote-work-form m-auto max-h-[calc(100dvh-1rem)] w-[calc(100%_-_1rem)] max-w-xl flex-col overflow-hidden rounded-xl border border-[#dfe4e8] bg-white p-0 shadow-xl open:flex backdrop:bg-black/55 sm:max-h-[calc(100dvh-3rem)] sm:w-[calc(100%_-_3rem)]">
    <header className="flex shrink-0 items-start justify-between gap-4 border-b border-[#e2e6e9] px-5 py-4 sm:px-6"><div><p className="text-xs font-medium text-[#176e60]">Ponto registrado com sucesso</p><h2 id={titleId} className="mt-1 text-lg font-semibold tracking-tight text-[#27313c]">{kind === 'plan' ? 'Planejamento da jornada' : 'Entregas da jornada'}</h2><p className="mt-2 text-xs leading-6 text-[#626e7a]">{kind === 'plan' ? 'Complete as atividades previstas para esta entrada.' : 'Conte o que foi realizado e o que precisa continuar.'}</p></div><button type="button" aria-label="Preencher evidências depois" className="btn-ghost shrink-0" disabled={busy} onClick={onClose}><X size={18} /></button></header>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-5 sm:px-6"><RemoteWorkContentForm key={`${session.id}:${kind}`} session={session} kind={kind} initialBody={initialBody} initialFiles={initialFiles} onSaved={onClose} onPendingChange={setBusy} formId={`${titleId}-form`} externalActions /></div>
    <footer className="flex shrink-0 flex-col-reverse gap-3 border-t border-[#e2e6e9] bg-[#fafbfc] px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6"><button type="button" className="rounded-md px-2 py-2 text-xs font-medium text-[#626e7a] disabled:opacity-50" disabled={busy} onClick={onClose}>Preencher depois</button><button type="submit" form={`${titleId}-form`} className="btn-primary min-h-11 !rounded-md !text-[13px]" disabled={busy}>{busy ? <LoaderCircle size={15} className="animate-spin motion-reduce:animate-none" /> : <Send size={15} />}{busy ? 'Enviando…' : kind === 'plan' ? 'Salvar planejamento' : 'Registrar entregas'}</button></footer>
  </dialog>;
}
