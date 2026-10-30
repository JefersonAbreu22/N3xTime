import { useEffect, useId, useState } from 'react';
import { ImagePlus, Paperclip, X } from 'lucide-react';
import toast from 'react-hot-toast';

const allowed = new Set(['image/png', 'image/jpeg', 'image/webp']);
export default function RemoteWorkPrintPicker({ files, onChange, disabled = false }: { files: File[]; onChange: (files: File[]) => void; disabled?: boolean }) {
  const id = useId();
  const [previews, setPreviews] = useState<Array<{ file: File; url: string }>>([]);
  useEffect(() => {
    const next = files.map(file => ({ file, url: URL.createObjectURL(file) })); setPreviews(next);
    return () => { for (const preview of next) URL.revokeObjectURL(preview.url); };
  }, [files]);
  const add = (incoming: File[]) => {
    if (disabled) return;
    if (incoming.some(file => !allowed.has(file.type))) { toast.error('Envie prints em PNG, JPG ou WEBP.'); return; }
    if (incoming.some(file => file.size > 5 * 1024 * 1024 || !file.size)) { toast.error('Cada print deve ter conteúdo e no máximo 5 MB.'); return; }
    const next = [...files];
    for (const file of incoming) if (!next.some(existing => existing.name === file.name && existing.size === file.size && existing.lastModified === file.lastModified)) next.push(file);
    if (next.length > 5) { toast.error('Anexe até 5 prints por envio.'); return; }
    onChange(next);
  };
  return <div className="space-y-3">
    <div className="flex items-center justify-between gap-3 text-xs"><strong className="inline-flex items-center gap-2 font-semibold text-[#42665b]"><Paperclip size={14} />Prints da atividade <span className="font-normal text-[#839a8e]">(opcional)</span></strong><span className="text-[10px] text-[#839a8e]">{files.length}/5</span></div>
    <div role="group" aria-label="Anexar prints da atividade" tabIndex={disabled ? -1 : 0} onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); add(Array.from(event.dataTransfer.files)); }} onPaste={event => { const images = Array.from(event.clipboardData.items).filter(item => item.kind === 'file').map(item => item.getAsFile()).filter((file): file is File => Boolean(file)); if (images.length) { event.preventDefault(); add(images); } }} className="rounded-xl border border-dashed border-[#bfd8c9] bg-[#f5faf7] p-4 text-center outline-none focus:border-[#117c72] focus:ring-2 focus:ring-[#117c72]/15">
      <ImagePlus size={22} className="mx-auto text-[#77a088]" /><p className="mt-2 text-xs leading-6 text-[#698875]">Arraste imagens ou clique nesta área e cole o print com Ctrl+V.</p><label htmlFor={id} className={`mt-2 inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-[#117c72] ${disabled ? 'pointer-events-none opacity-50' : ''}`}><Paperclip size={13} />Selecionar imagens</label><input id={id} aria-label="Selecionar prints da atividade" className="sr-only" type="file" accept="image/png,image/jpeg,image/webp" multiple disabled={disabled} onChange={event => { add(Array.from(event.target.files ?? [])); event.target.value = ''; }} /><p className="mt-2 text-[10px] text-[#8ca191]">PNG, JPG ou WEBP · até 5 MB por imagem · envio junto com a declaração</p>
    </div>
    {!!previews.length && <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">{previews.map(({ file, url }, index) => <li key={`${file.name}:${index}`} className="relative overflow-hidden rounded-xl border border-[#dce8df] bg-white"><img src={url} alt={`Prévia do print: ${file.name}`} className="aspect-[4/3] w-full bg-[#f0f5f1] object-contain" /><div className="truncate p-2 pr-3 text-[10px] text-[#6c8b78]" title={file.name}>{file.name}</div><button type="button" disabled={disabled} aria-label={`Remover print ${file.name}`} className="absolute right-1 top-1 rounded-full bg-white/95 p-1.5 text-[#6b8775] shadow-sm" onClick={() => onChange(files.filter((_, fileIndex) => fileIndex !== index))}><X size={13} /></button></li>)}</ul>}
  </div>;
}
