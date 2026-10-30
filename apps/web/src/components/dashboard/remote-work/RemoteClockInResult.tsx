import { ArrowRight, Check, CheckCircle2, Clock3, FileCheck2, LoaderCircle, Paperclip } from 'lucide-react';
import { remoteTime } from './remoteWorkUtils';

export type RemoteClockReceipt = {
  recordType: string;
  recordedAt: string | null;
  date: string;
  sessionId: number | null;
  detailsRequired: boolean;
  planSaved: boolean;
  pendingPrints: number;
  reviewRequired: boolean;
  summaryPending: boolean;
};

const titles: Record<string, string> = { entry: 'Entrada registrada', lunch_start: 'Saída para almoço registrada', lunch_end: 'Retorno registrado', exit: 'Saída registrada' };

export default function RemoteClockInResult({ receipt, busy, opening, detailsError, onDetails, onJourney, onClose }: {
  receipt: RemoteClockReceipt;
  busy: boolean;
  opening: boolean;
  detailsError: boolean;
  onDetails: () => void;
  onJourney: () => void;
  onClose: () => void;
}) {
  const pendingPlan = receipt.recordType === 'entry' && receipt.detailsRequired && (!receipt.planSaved || receipt.pendingPrints > 0);
  const needsDelivery = receipt.recordType === 'exit' && receipt.detailsRequired;
  const hasNextStep = pendingPlan || needsDelivery;
  return <>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-6 sm:px-6">
      <div role="status" className="flex items-start gap-4">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#e9f5ef] text-[#176e60]"><CheckCircle2 size={24} strokeWidth={1.75} /></span>
        <div className="min-w-0"><h3 className="text-lg font-semibold tracking-tight text-[#27313c]">{titles[receipt.recordType] || 'Ponto registrado'}</h3><p className="mt-1 text-[13px] leading-6 text-[#626e7a]">Sua marcação foi salva com a foto e a localização.</p></div>
      </div>
      <div className="my-5 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#e2e6e9] px-4 py-3">
        <span className="inline-flex items-center gap-2 text-xs text-[#626e7a]"><Clock3 size={15} />Horário do registro</span>
        <strong className="text-2xl font-semibold tracking-tight tabular-nums text-[#27313c]">{remoteTime(receipt.recordedAt)}</strong>
      </div>
      {receipt.reviewRequired && <p className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs leading-6 text-amber-900">A marcação foi enviada para aprovação da liderança por estar fora da área configurada.</p>}
      {receipt.summaryPending && <p className="mb-4 text-xs leading-6 text-[#626e7a]">O ponto está salvo. O resumo de horas está aguardando atualização.</p>}
      {receipt.recordType === 'entry' && receipt.detailsRequired && <div className="space-y-2 text-[13px]">
        <p className={`flex items-center gap-2 ${receipt.planSaved ? 'text-[#176e60]' : 'text-[#626e7a]'}`}>{receipt.planSaved ? <Check size={15} /> : <FileCheck2 size={15} />}{receipt.planSaved ? 'Planejamento salvo na jornada' : 'Planejamento para completar'}</p>
        {receipt.pendingPrints > 0 && <p className="flex items-center gap-2 text-[#626e7a]"><Paperclip size={15} />{receipt.pendingPrints} {receipt.pendingPrints === 1 ? 'print aguardando envio' : 'prints aguardando envio'}</p>}
      </div>}
      {busy ? <p role="status" className="mt-5 flex items-center gap-2 rounded-lg bg-[#f5f8f7] px-3 py-3 text-xs leading-5 text-[#626e7a]"><LoaderCircle size={15} className="shrink-0 animate-spin motion-reduce:animate-none" />Seu ponto já está salvo. Finalizando o envio dos anexos…</p> : hasNextStep ? <div className="mt-5 border-t border-[#e2e6e9] pt-4"><h4 className="text-[13px] font-medium text-[#27313c]">{needsDelivery ? 'Como foi a jornada?' : receipt.planSaved ? 'Falta concluir os anexos' : 'Complete o planejamento'}</h4><p className="mt-1 text-xs leading-6 text-[#626e7a]">{needsDelivery ? 'Reúna as entregas e os impedimentos para a conferência da gestão.' : 'Seu texto e os prints continuam disponíveis nesta janela. Você pode concluir agora ou depois em Jornada remota.'}</p></div> : <p className="mt-5 text-xs leading-6 text-[#626e7a]">{!receipt.detailsRequired ? 'Seu registro está disponível no espelho de ponto.' : receipt.recordType === 'entry' ? 'Boa jornada! Você pode acompanhar as próximas etapas em Jornada remota.' : receipt.recordType === 'lunch_start' ? 'Bom intervalo! As confirmações ficam pausadas até o retorno.' : receipt.recordType === 'lunch_end' ? 'Bom retorno! O acompanhamento continua a partir desta marcação.' : 'Os registros desta jornada estão disponíveis para consulta.'}</p>}
      {detailsError && <p role="alert" className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs leading-6 text-amber-900">Não foi possível abrir o detalhamento agora. Seu ponto está salvo e o rascunho permanece nesta janela. Tente novamente ou acesse Jornada remota depois.</p>}
    </div>
    <footer className="shrink-0 border-t border-[#e2e6e9] bg-[#fafbfc] px-5 py-4 sm:px-6">
      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
        <button type="button" disabled={busy || opening} onClick={onClose} className="rounded-md px-2 py-2 text-xs font-medium text-[#626e7a] hover:text-[#27313c] disabled:opacity-50">{hasNextStep ? 'Preencher depois' : 'Concluir'}</button>
        <button type="button" disabled={busy || opening} onClick={hasNextStep ? onDetails : onJourney} className="btn-primary min-h-11 w-full !rounded-md !text-[13px] sm:w-auto">{opening || busy ? <LoaderCircle size={15} className="animate-spin motion-reduce:animate-none" /> : <ArrowRight size={15} />}{opening ? 'Abrindo…' : hasNextStep ? needsDelivery ? 'Informar entregas' : receipt.planSaved ? 'Concluir envio dos prints' : 'Completar planejamento' : receipt.detailsRequired ? 'Ver minha jornada' : 'Ver minhas marcações'}</button>
      </div>
    </footer>
  </>;
}
