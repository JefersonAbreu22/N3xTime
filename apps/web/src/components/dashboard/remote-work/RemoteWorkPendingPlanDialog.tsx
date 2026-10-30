import { useId, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckCheck, RefreshCw, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { remoteWorkApi } from '../../../services/remoteWorkApi';
import { remoteWorkError } from './remoteWorkUtils';
import RemoteWorkPrintPicker from './RemoteWorkPrintPicker';

// A saved point must never be submitted again to recover its planning text.
export default function RemoteWorkPendingPlanDialog({ date, initialBody, initialFiles = [], onClose }: { date: string; initialBody: string; initialFiles?: File[]; onClose: () => void }) {
  const [body, setBody] = useState(initialBody);
  const [files, setFiles] = useState(initialFiles);
  const formId = useId();
  const client = useQueryClient();
  const mutation = useMutation({ mutationFn: async () => {
    const context = await remoteWorkApi.mine(date);
    if (!context.session) throw new Error('O detalhamento ainda não está disponível para esta entrada. Seu ponto continua salvo.');
    return remoteWorkApi.content(context.session.id, { action: 'plan', body: body.trim() }, files);
  }, onSuccess: () => { toast.success('Planejamento recuperado e salvo. Seu ponto permanece o mesmo.'); void client.invalidateQueries({ queryKey: ['remote-work'] }); onClose(); } });
  return <dialog ref={node => { if (node && !node.open) node.showModal(); }} onClose={onClose} onCancel={event => { if (mutation.isPending) event.preventDefault(); }} aria-labelledby={`${formId}-title`} className="remote-work-form m-auto max-h-[calc(100dvh-1rem)] w-[calc(100%_-_1rem)] max-w-xl flex-col overflow-hidden rounded-xl border border-[#dfe4e8] bg-white p-0 shadow-xl open:flex backdrop:bg-black/55 sm:max-h-[calc(100dvh-3rem)] sm:w-[calc(100%_-_3rem)]">
    <header className="flex shrink-0 items-start justify-between gap-4 border-b border-[#e2e6e9] px-5 py-4 sm:px-6"><div><p className="flex items-center gap-2 text-xs font-medium text-[#176e60]"><CheckCheck size={15} />Seu ponto continua salvo</p><h2 id={`${formId}-title`} className="mt-1 text-lg font-semibold tracking-tight text-[#27313c]">Concluir planejamento e anexos</h2></div><button type="button" disabled={mutation.isPending} onClick={onClose} aria-label="Fechar e preencher depois" className="btn-ghost shrink-0"><X size={18} /></button></header>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-5 sm:px-6"><p className="mb-4 text-xs leading-6 text-[#626e7a]">Seu texto e os prints foram preservados nesta janela. Tente enviar novamente; isso não registra outra marcação.</p>
      <form id={formId} className="space-y-4" onSubmit={event => { event.preventDefault(); if (!mutation.isPending) mutation.mutate(); }}><label className="block text-xs font-medium text-[#414d59]">Seu planejamento<textarea className="input-field mt-2 min-h-32 w-full resize-y text-sm" value={body} onChange={event => setBody(event.target.value)} minLength={10} maxLength={4000} required disabled={mutation.isPending} /></label><RemoteWorkPrintPicker files={files} onChange={setFiles} disabled={mutation.isPending} />{mutation.isError && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-6 text-amber-900">{mutation.error instanceof Error && !('response' in mutation.error) ? mutation.error.message : remoteWorkError(mutation.error)}</p>}</form>
    </div>
    <footer className="flex shrink-0 flex-col-reverse gap-3 border-t border-[#e2e6e9] bg-[#fafbfc] px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6"><button type="button" className="rounded-md px-2 py-2 text-xs font-medium text-[#626e7a] disabled:opacity-50" disabled={mutation.isPending} onClick={onClose}>Preencher depois</button><button type="submit" form={formId} className="btn-primary min-h-11 !rounded-md !text-[13px]" disabled={mutation.isPending || body.trim().length < 10}><RefreshCw size={14} className={mutation.isPending ? 'animate-spin motion-reduce:animate-none' : ''} />{mutation.isPending ? 'Enviando…' : 'Tentar enviar novamente'}</button></footer>
  </dialog>;
}
