import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, Paperclip, Send } from 'lucide-react';
import toast from 'react-hot-toast';
import { remoteWorkApi, type RemoteCheckIn, type RemoteWorkSession } from '../../../services/remoteWorkApi';
import { remoteWorkError } from './remoteWorkUtils';
import RemoteWorkPrintPicker from './RemoteWorkPrintPicker';
import './remote-work.css';

export function RemoteWorkContentForm({ session, kind, onSaved, initialBody, initialFiles = [], onPendingChange, formId, externalActions = false }: { session: RemoteWorkSession; kind: 'plan' | 'delivery' | 'reply'; onSaved?: () => void; initialBody?: string; initialFiles?: File[]; onPendingChange?: (pending: boolean) => void; formId?: string; externalActions?: boolean }) {
  const client = useQueryClient();
  const [draftBody, setDraftBody] = useState<string | null>(null);
  const body = draftBody ?? (initialBody || (kind === 'plan' ? session.plan ?? '' : kind === 'delivery' ? session.deliveries ?? '' : ''));
  const [blockers, setBlockers] = useState(session.blockers ?? '');
  const [links, setLinks] = useState((session.links ?? []).join('\n'));
  const [files, setFiles] = useState<File[]>(initialFiles);
  const mutation = useMutation({ mutationFn: () => remoteWorkApi.content(session.id, kind === 'delivery' ? { action: kind, body: body.trim(), blockers: blockers.trim(), links: links.split('\n').map(value => value.trim()).filter(Boolean) } : { action: kind, body: body.trim() }, files),
    onSuccess: async () => { toast.success('Declaração e anexos salvos no histórico da jornada.'); await client.invalidateQueries({ queryKey: ['remote-work'] }); setDraftBody(null); setFiles([]); onSaved?.(); }, onError: error => toast.error(remoteWorkError(error)) });
  useEffect(() => { onPendingChange?.(mutation.isPending); return () => onPendingChange?.(false); }, [mutation.isPending, onPendingChange]);
  const label = kind === 'plan' ? 'O que você planeja realizar?' : kind === 'delivery' ? 'O que foi realizado nesta jornada?' : 'Seu esclarecimento';
  return <form id={formId} className="remote-work-form min-w-0" onSubmit={event => { event.preventDefault(); if (body.trim().length < 10) { toast.error('Descreva a atividade com pelo menos 10 caracteres.'); return; } if (!mutation.isPending) mutation.mutate(); }}>
    <fieldset disabled={mutation.isPending} className="min-w-0 space-y-3">
    <label className="block text-xs font-semibold text-[#27313c]">{label}<textarea className="input-field mt-2 min-h-28 w-full resize-y text-sm" value={body} onChange={event => setDraftBody(event.target.value)} minLength={10} maxLength={kind === 'reply' ? 2000 : 4000} required placeholder={kind === 'plan' ? 'Ex.: concluir os chamados do projeto e preparar a revisão da equipe.' : kind === 'delivery' ? 'Descreva as entregas, atendimentos ou etapas concluídas.' : 'Explique o contexto solicitado pela liderança.'} /></label>
    {kind === 'delivery' && <><label className="block text-xs font-semibold text-[#27313c]">Pendências ou impedimentos <span className="font-normal text-[#626e7a]">(opcional)</span><textarea className="input-field mt-2 min-h-20 w-full resize-y text-sm" maxLength={2000} value={blockers} onChange={event => setBlockers(event.target.value)} placeholder="Reuniões, dependências, problemas de acesso ou atividades que precisam continuar." /></label><label className="block text-xs font-semibold text-[#27313c]">Links de referência <span className="font-normal text-[#626e7a]">(até 5, um por linha)</span><textarea className="input-field mt-2 min-h-20 w-full resize-y text-sm" maxLength={10244} value={links} onChange={event => setLinks(event.target.value)} placeholder="https://sistema-da-empresa/chamado/123" /></label></>}
    <details open={initialFiles.length > 0 || undefined} className="group rounded-lg border border-[#e2e6e9]"><summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-3 text-xs font-medium text-[#414d59] [&::-webkit-details-marker]:hidden"><Paperclip size={14} />Anexar prints <span className="font-normal text-[#626e7a]">{files.length ? `(${files.length}/5)` : '(opcional)'}</span><ChevronDown size={14} className="ml-auto transition-transform group-open:rotate-180 motion-reduce:transition-none" /></summary><div className="border-t border-[#e2e6e9] p-3"><RemoteWorkPrintPicker files={files} onChange={setFiles} disabled={mutation.isPending} /></div></details>
    <div className="flex flex-wrap items-center justify-between gap-3"><small className="text-xs leading-5 text-[#626e7a]">Descreva com pelo menos 10 caracteres. O envio terá o horário do servidor.</small>{!externalActions && <button type="submit" className="btn-primary" disabled={mutation.isPending || body.trim().length < 10}><Send size={14} />{mutation.isPending ? 'Enviando declaração e prints…' : kind === 'plan' ? 'Salvar planejamento' : kind === 'delivery' ? 'Registrar entregas' : 'Enviar esclarecimento'}</button>}</div>
    </fieldset>
  </form>;
}

export function RemoteCheckInForm({ session, checkIn }: { session: RemoteWorkSession; checkIn: RemoteCheckIn }) {
  const client = useQueryClient();
  const [activity, setActivity] = useState('');
  const [explanation, setExplanation] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const late = checkIn.state === 'missed';
  const mutation = useMutation({ mutationFn: () => remoteWorkApi.confirm(session.id, checkIn.id, { activity: activity.trim(), explanation: explanation.trim() || undefined }, files),
    onSuccess: () => { toast.success('Confirmação registrada.'); void client.invalidateQueries({ queryKey: ['remote-work'] }); },
    onError: error => { toast.error(remoteWorkError(error)); void client.invalidateQueries({ queryKey: ['remote-work'] }); } });
  return <form onSubmit={event => { event.preventDefault(); if (!mutation.isPending) mutation.mutate(); }} className="remote-work-form mt-3 rounded-lg border border-[#dfe6e8] bg-[#fafbfc] p-4">
    <fieldset disabled={mutation.isPending} className="min-w-0 space-y-3">
    <label className="block text-xs font-semibold text-[#27313c]">Em qual atividade você está ou estava trabalhando?<textarea className="input-field mt-2 min-h-20 w-full resize-y text-sm" minLength={10} maxLength={4000} required value={activity} onChange={event => setActivity(event.target.value)} /></label>
    {late && <label className="block text-xs font-semibold text-[#96723f]">Por que não foi possível responder na janela prevista?<textarea className="input-field mt-2 min-h-20 w-full resize-y text-sm" minLength={10} maxLength={2000} required value={explanation} onChange={event => setExplanation(event.target.value)} placeholder="Ex.: estava em uma reunião ou sem conexão. Informe o contexto." /></label>}
    <RemoteWorkPrintPicker files={files} onChange={setFiles} disabled={mutation.isPending} />
    <button type="submit" className="btn-primary" disabled={mutation.isPending || activity.trim().length < 10 || late && explanation.trim().length < 10}><Check size={14} />{mutation.isPending ? 'Enviando resposta e prints…' : late ? 'Registrar resposta e contexto' : 'Confirmar atividade'}</button>
    </fieldset>
  </form>;
}
