import { useEffect, useRef, useState } from 'react';
import { Download, ImageIcon, LoaderCircle, X } from 'lucide-react';
import { remoteWorkApi, type RemoteWorkAttachment } from '../../../services/remoteWorkApi';

export default function RemoteWorkPrints({ files }: { files: RemoteWorkAttachment[] }) {
  const [selected, setSelected] = useState<RemoteWorkAttachment | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!selected) return;
    dialog.current?.showModal();
    const controller = new AbortController(); let objectUrl: string | null = null;
    void remoteWorkApi.attachment(selected.session_id, selected.id, controller.signal).then(blob => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob); setUrl(objectUrl);
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [selected]);
  const close = () => { dialog.current?.close(); setSelected(null); setUrl(null); setError(false); };
  if (!files.length) return null;
  return <div className="mt-3 space-y-2"><div className="text-[10px] font-semibold uppercase tracking-wider text-[#87a08e]">Prints anexados · {files.length}</div><ul className="grid gap-2 sm:grid-cols-2">{files.map(file => <li key={file.id}><button type="button" className="flex w-full items-center gap-3 rounded-xl border border-[#dce8df] bg-[#f7faf8] p-3 text-left hover:border-[#9bbfa9]" onClick={() => { setUrl(null); setError(false); setSelected(file); }}><ImageIcon size={21} className="shrink-0 text-[#739b83]" /><span className="min-w-0 flex-1"><strong className="block truncate text-[11px] font-medium text-[#52755e]" title={file.filename}>{file.filename}</strong><small className="mt-1 block text-[10px] text-[#91a193]">{Math.max(1, Math.ceil(file.byte_size / 1024))} KB · visualizar</small></span></button></li>)}</ul>
    {selected && <dialog ref={dialog} onClose={close} aria-label={`Print ${selected.filename}`} className="m-auto max-h-[92dvh] w-[calc(100%_-_2rem)] max-w-5xl overflow-y-auto rounded-2xl border-0 bg-white p-4 shadow-2xl backdrop:bg-black/65"><div className="mb-4 flex items-center justify-between gap-3"><div className="min-w-0"><h3 className="break-all text-sm font-semibold text-[#426950]">{selected.filename}</h3><p className="mt-1 text-[10px] text-[#8aa08f]">Enviado em {new Date(selected.created_at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}</p></div><div className="flex shrink-0 items-center gap-2">{url && <a className="btn-secondary text-xs" href={url} download={selected.filename}><Download size={14} />Baixar</a>}<button type="button" className="btn-ghost" aria-label="Fechar print" onClick={close}><X size={18} /></button></div></div>{error ? <p role="alert" className="rounded-xl bg-[#fff7eb] p-5 text-xs leading-6 text-[#a07c48]">Não foi possível abrir este print. Confira sua conexão e permissão de acesso. Anexos vencidos deixam de ficar disponíveis.</p> : url ? <img src={url} alt={`Print enviado: ${selected.filename}`} className="mx-auto max-h-[72dvh] max-w-full rounded-lg object-contain" onError={() => setError(true)} /> : <div role="status" className="flex min-h-48 items-center justify-center gap-3 text-sm text-[#7e9987]"><LoaderCircle size={19} className="animate-spin" />Abrindo print…</div>}</dialog>}
  </div>;
}
