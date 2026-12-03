import { useState, useRef, useCallback, useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { ArrowLeft, ArrowRight, Camera, CameraOff, Check, CheckCircle2, ChevronDown, ClipboardList, LoaderCircle, MapPin, Paperclip, X } from 'lucide-react';
import { http } from '../../services/http';
import { remoteWorkApi, type RemoteWorkSession } from '../../services/remoteWorkApi';
import RemoteWorkFollowUpDialog from './remote-work/RemoteWorkFollowUpDialog';
import RemoteWorkPendingPlanDialog from './remote-work/RemoteWorkPendingPlanDialog';
import RemoteWorkPrintPicker from './remote-work/RemoteWorkPrintPicker';
import RemoteClockInResult, { type RemoteClockReceipt } from './remote-work/RemoteClockInResult';
import { useAuthStore } from '../../stores/authStore';

type RemoteClockInModalProps = {
  isOpen: boolean;
  onClose: () => void;
};
const clockLabels = { entry: 'Entrada', lunch_start: 'Saída para almoço', lunch_end: 'Retorno do almoço', exit: 'Saída' };
type ClockRecordType = keyof typeof clockLabels;
type ClockSubmission = { capturedPhoto: Blob; plan?: string; files: File[]; detailsRequired: boolean; recordType: ClockRecordType };

export default function RemoteClockInModal({ isOpen, onClose }: RemoteClockInModalProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const user = useAuthStore(state => state.user);
  const context = useQuery({ queryKey: ['remote-work', user?.company.id, user?.id, 'clock-context'], queryFn: () => remoteWorkApi.mine(), enabled: isOpen, staleTime: 0, refetchOnWindowFocus: false });
  const [selectedRecordType, setSelectedRecordType] = useState<ClockRecordType | null>(null);
  const availableTypes = context.data?.available_record_types ?? [];
  const nextType = selectedRecordType && availableTypes.includes(selectedRecordType) ? selectedRecordType : context.data?.next_record_type;
  const needsPlan = context.data?.requirement.required && nextType === 'entry';
  const [entryPlan, setEntryPlan] = useState('');
  const [entryPrints, setEntryPrints] = useState<File[]>([]);
  const [planReviewed, setPlanReviewed] = useState(false);
  const [skipPlan, setSkipPlan] = useState(false);
  const [receipt, setReceipt] = useState<RemoteClockReceipt | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [pendingPlanDate, setPendingPlanDate] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraReady, setCameraReady] = useState(false);
  const [location, setLocation] = useState<{ lat: number; lng: number; accuracy?: number } | null>(null);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [followUp, setFollowUp] = useState<{ session: RemoteWorkSession; kind: 'plan' | 'delivery' } | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const cameraGeneration = useRef(0);
  const locationGeneration = useRef(0);
  const attachCamera = useCallback((node: HTMLVideoElement | null) => {
    videoRef.current = node;
    if (node && streamRef.current) node.srcObject = streamRef.current;
  }, []);

  const startCamera = useCallback(async () => {
    const generation = ++cameraGeneration.current;
    setCameraError(null);
    setCameraReady(false);
    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = null;
    setStream(null);
    try {
      const mediaStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user' },
        audio: false,
      });
      if (generation !== cameraGeneration.current) { mediaStream.getTracks().forEach(track => track.stop()); return; }
      streamRef.current = mediaStream;
      setStream(mediaStream);
    } catch (err) {
      if (generation !== cameraGeneration.current) return;
      console.error('Error accessing camera:', err);
      setCameraError('Não foi possível acessar a câmera. Confira a permissão do navegador e se outro aplicativo está usando a câmera.');
    }
  }, []);

  const stopCamera = useCallback(() => {
    cameraGeneration.current++;
    setCameraReady(false);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      setStream(null);
    }
  }, []);

  const getLocation = useCallback(() => {
    const generation = ++locationGeneration.current;
    setLocation(null);
    setLocationError(null);
    if (!navigator.geolocation) {
      setLocationError('Geolocalização não é suportada pelo seu navegador.');
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (generation !== locationGeneration.current) return;
        setLocation({
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          accuracy: position.coords.accuracy,
        });
        setLocationError(null);
      },
      (error) => {
        if (generation !== locationGeneration.current) return;
        console.error('Error getting location:', error);
        setLocationError('Não foi possível obter sua localização. Verifique as permissões do navegador.');
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  }, []);
  const cancelLocation = useCallback(() => { locationGeneration.current++; }, []);
  const showingPlan = Boolean(needsPlan && !planReviewed && !receipt);
  const dayEnded = context.isSuccess && context.data.next_record_type === null;
  const isCapturing = isOpen && !showingPlan && context.isSuccess && !dayEnded && !receipt && !followUp && !pendingPlanDate;

  useEffect(() => {
    if (videoRef.current && stream) {
      videoRef.current.srcObject = stream;
    }
  }, [stream, isOpen]);

  useEffect(() => {
    if (isCapturing) {
      startCamera();
      getLocation();
    }
    return () => { cancelLocation(); stopCamera(); };
  }, [isCapturing, startCamera, stopCamera, getLocation, cancelLocation]);

  useEffect(() => {
    if (!isOpen) {
      setLocation(null);
      setLocationError(null);
      setIsScanning(false);
      setFollowUp(null);
      setEntryPlan('');
      setEntryPrints([]);
      setPendingPlanDate(null);
      setPlanReviewed(false);
      setSkipPlan(false);
      setReceipt(null);
      setSubmitError(null);
      setSelectedRecordType(null);
    }
  }, [isOpen]);

  const registerRemoteRecord = useMutation({
    mutationFn: async ({ capturedPhoto, plan, recordType }: ClockSubmission) => {
      if (!location) throw new Error('Localização é obrigatória');
      if (!capturedPhoto) throw new Error('Foto é obrigatória');

      const formData = new FormData();
      formData.append('latitude', String(location.lat));
      formData.append('longitude', String(location.lng));
      if (location.accuracy) {
        formData.append('gps_accuracy', String(location.accuracy));
      }
      formData.append('record_type', recordType);
      formData.append('foto', capturedPhoto, 'photo.jpg');
      if (plan) formData.append('remote_work_plan', plan);

      const res = await http.post<{ message?: string; reviewRequired?: boolean; locationStatus?: string; distance?: number; remoteWorkSessionId?: number | null; remoteWorkPlanSaved?: boolean; summaryPending?: boolean; data?: { record_type?: string; record_time?: string } }>('/records/remote', formData, {
        headers: {
          'Content-Type': 'multipart/form-data',
        },
      });
      return res.data;
    },
    onSuccess: async (response, variables) => {
      queryClient.invalidateQueries({ queryKey: ['records', 'me'] });
      queryClient.invalidateQueries({ queryKey: ['records', 'recent'] });
      queryClient.invalidateQueries({ queryKey: ['reports', 'attendance'] });
      queryClient.invalidateQueries({ queryKey: ['reports', 'dailySheet'] });
      queryClient.invalidateQueries({ queryKey: ['reports', 'hr-summary'] });
      queryClient.invalidateQueries({ queryKey: ['my-point', 'summary'] });
      queryClient.invalidateQueries({ queryKey: ['my-point', 'cumulative-bank-hours'] });
      queryClient.invalidateQueries({ queryKey: ['overview', 'hr-summary'] });
      queryClient.invalidateQueries({ queryKey: ['overview', 'recent-records'] });
      queryClient.invalidateQueries({ queryKey: ['remote-work'] });
      setIsScanning(false);
      stopCamera();
      const recordDate = response.data?.record_time ? new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(response.data.record_time)) : new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
      const result: RemoteClockReceipt = {
        recordType: response.data?.record_type ?? '', recordedAt: response.data?.record_time ?? null, date: recordDate,
        sessionId: response.remoteWorkSessionId ?? null, detailsRequired: Boolean(response.remoteWorkSessionId || variables.detailsRequired),
        planSaved: Boolean(response.remoteWorkPlanSaved), pendingPrints: variables.files.length,
        reviewRequired: Boolean(response.reviewRequired || response.locationStatus === 'out_of_area'), summaryPending: Boolean(response.summaryPending),
      };
      setReceipt(result);
      if (result.recordType === 'entry' && result.sessionId && variables.plan && variables.files.length) {
        try {
          await remoteWorkApi.content(result.sessionId, { action: 'plan', body: variables.plan }, variables.files);
          setReceipt({ ...result, planSaved: true, pendingPrints: 0 });
          setEntryPrints([]);
          void queryClient.invalidateQueries({ queryKey: ['remote-work'] });
        } catch {
          toast('Seu ponto está salvo. Os prints continuam nesta janela para você tentar enviar novamente.');
        }
      }
    },
    onError: (error: unknown) => {
      setIsScanning(false);
      const err = error as { response?: { data?: { error?: string } }; message?: string };
      setSubmitError(err.response?.data?.error || err.message || 'Erro ao registrar o ponto.');
      void context.refetch();
    },
  });

  const openDetails = useMutation({ mutationFn: async () => {
    if (!receipt) return;
    if (receipt.recordType === 'entry' && (!receipt.sessionId || receipt.pendingPrints > 0)) { setPendingPlanDate(receipt.date); return; }
    const current = await remoteWorkApi.mine(receipt.date);
    if (!current.session) throw new Error('Detalhamento temporariamente indisponível.');
    setFollowUp({ session: current.session, kind: receipt.recordType === 'exit' ? 'delivery' : 'plan' });
  } });

  const captureAndSubmit = () => {
    if (isScanning || registerRemoteRecord.isPending) return;
    if (!nextType) return;
    if (!location) {
      toast.error('Aguarde a obtenção da localização.');
      return;
    }
    if (needsPlan && !skipPlan && entryPlan.trim().length < 10) {
      toast.error('Descreva seu planejamento com pelo menos 10 caracteres.');
      return;
    }
    
    setIsScanning(true);
    setSubmitError(null);
    
      if (videoRef.current && canvasRef.current) {
        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (!video.videoWidth || !video.videoHeight) { setIsScanning(false); toast.error('Aguarde a câmera ficar pronta.'); return; }
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          // Espelha o canvas para que a foto salva fique com a orientação correta
          ctx.translate(canvas.width, 0);
          ctx.scale(-1, 1);
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          
          canvas.toBlob((blob) => {
            if (blob) {
              registerRemoteRecord.mutate({ capturedPhoto: blob, plan: needsPlan && !skipPlan ? entryPlan.trim() : undefined, files: needsPlan && !skipPlan ? entryPrints : [], detailsRequired: Boolean(context.data?.requirement.required), recordType: nextType });
            } else {
              setIsScanning(false);
              toast.error('Erro ao capturar imagem da câmera.');
            }
          }, 'image/jpeg', 0.8);
        } else {
          setIsScanning(false);
        }
      } else {
        setIsScanning(false);
      }
  };

  useEffect(() => { contentRef.current?.scrollTo({ top: 0, behavior: 'instant' }); }, [showingPlan, receipt]);

  if (!isOpen) return null;

  if (pendingPlanDate) return <RemoteWorkPendingPlanDialog date={pendingPlanDate} initialBody={entryPlan} initialFiles={entryPrints} onClose={onClose} />;
  if (followUp) return <RemoteWorkFollowUpDialog session={followUp.session} kind={followUp.kind} initialBody={followUp.kind === 'plan' ? entryPlan : undefined} initialFiles={followUp.kind === 'plan' ? entryPrints : undefined} onClose={onClose} />;

  const busy = isScanning || registerRemoteRecord.isPending;
  const canRegister = Boolean(nextType && location && stream && cameraReady && !busy && !dayEnded && context.isSuccess);
  const hasPlanStep = receipt ? receipt.recordType === 'entry' && receipt.detailsRequired : needsPlan;
  const goToJourney = () => {
    const hasDetails = receipt ? receipt.detailsRequired : context.data?.requirement.required || context.data?.session;
    onClose(); navigate(hasDetails ? `/dashboard/remote-work?view=mine${receipt ? `&date=${receipt.date}` : ''}` : '/dashboard/my-point');
  };

  return (
    <dialog
      ref={node => { if (node && !node.open) node.showModal(); }}
      aria-labelledby="remote-clock-title"
      aria-describedby="remote-clock-description"
      onClose={onClose}
      onCancel={event => { if (busy || openDetails.isPending) event.preventDefault(); }}
      className="remote-work-form m-auto max-h-[calc(100dvh-1rem)] w-[calc(100%_-_1rem)] max-w-xl flex-col overflow-hidden rounded-xl border border-[#dfe4e8] bg-white p-0 text-[#27313c] shadow-xl open:flex backdrop:bg-black/55 sm:max-h-[calc(100dvh-3rem)] sm:w-[calc(100%_-_3rem)]"
    >
      <header className="flex shrink-0 items-start justify-between gap-4 border-b border-[#e2e6e9] px-5 py-4 sm:px-6">
        <div className="min-w-0">
          <p className="break-words text-xs text-[#626e7a]">{user?.company.name || 'N3xTime'}</p>
          <h2 id="remote-clock-title" className="mt-1 text-lg font-semibold leading-7 tracking-tight sm:text-xl">{receipt ? 'Comprovante do ponto' : showingPlan ? 'Vamos começar sua jornada' : nextType ? clockLabels[nextType] : 'Ponto remoto'}</h2>
          <p id="remote-clock-description" aria-live="polite" className="mt-1 text-xs leading-5 text-[#626e7a]">{receipt ? 'Confira o registro e siga para a próxima etapa.' : context.isPending ? 'Consultando a próxima marcação…' : context.isError ? 'Atualize a consulta para continuar com seu ponto.' : dayEnded ? 'Consulte as marcações já realizadas.' : showingPlan ? 'Conte o que pretende realizar antes de confirmar a entrada.' : 'Confira a câmera e a localização antes de confirmar.'}</p>
        </div>
        <button type="button" onClick={onClose} disabled={busy || openDetails.isPending} aria-label="Fechar ponto remoto" className="-mr-1 flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-[#626e7a] transition-colors hover:bg-[#f0f3f5] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#026666] disabled:opacity-50">
          <X size={19} />
        </button>
      </header>

      {hasPlanStep && <nav aria-label="Etapas do ponto remoto" className="flex shrink-0 items-center gap-2 border-b border-[#e2e6e9] bg-[#fafbfc] px-5 py-3 text-xs sm:px-6">
        <button type="button" disabled={busy || Boolean(receipt)} onClick={() => { setPlanReviewed(false); setSkipPlan(false); }} aria-current={showingPlan ? 'step' : undefined} className={`inline-flex items-center gap-2 rounded-md px-1 py-1 ${showingPlan ? 'font-medium text-[#026666]' : 'text-[#626e7a]'}`}><span className={`flex h-5 w-5 items-center justify-center rounded-full text-[10px] ${showingPlan ? 'bg-[#026666] text-white' : 'bg-[#e8efeb] text-[#176e60]'}`}>{(receipt ? receipt.planSaved : planReviewed && !skipPlan) ? <Check size={12} /> : '1'}</span>Planejar</button>
        <ChevronDown size={13} className="-rotate-90 text-[#a2acb4]" />
        <span aria-current={!showingPlan && !receipt ? 'step' : undefined} className={`inline-flex items-center gap-2 ${!showingPlan && !receipt ? 'font-medium text-[#026666]' : 'text-[#626e7a]'}`}><span className={`flex h-5 w-5 items-center justify-center rounded-full text-[10px] ${!showingPlan && !receipt ? 'bg-[#026666] text-white' : 'bg-[#e8efeb]'}`}>{receipt ? <Check size={12} /> : '2'}</span>Confirmar</span>
        <ChevronDown size={13} className="-rotate-90 text-[#a2acb4]" /><span aria-current={receipt ? 'step' : undefined} className={receipt ? 'font-medium text-[#026666]' : 'text-[#626e7a]'}>Registrado</span>
      </nav>}

      {receipt ? <RemoteClockInResult receipt={receipt} busy={registerRemoteRecord.isPending} opening={openDetails.isPending} detailsError={openDetails.isError} onDetails={() => openDetails.mutate()} onJourney={goToJourney} onClose={onClose} /> : <>
      <div ref={contentRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-5 [scrollbar-gutter:stable] sm:px-6">
        {context.isPending ? <div role="status" className="flex min-h-40 items-center justify-center gap-3 text-sm text-[#626e7a]"><LoaderCircle size={20} className="animate-spin motion-reduce:animate-none" />Preparando seu ponto…</div> : context.isError ? <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs leading-6 text-amber-900"><p className="font-medium">Não foi possível consultar sua jornada.</p><p>Atualize para conferir a próxima marcação e as orientações da empresa.</p><button type="button" disabled={context.isFetching} onClick={() => void context.refetch()} className="mt-3 font-medium underline underline-offset-4 disabled:opacity-50">{context.isFetching ? 'Consultando…' : 'Tentar consultar novamente'}</button></div> : dayEnded ? <div className="py-6 text-center"><CheckCircle2 size={30} className="mx-auto text-[#176e60]" /><h3 className="mt-3 text-base font-semibold">Marcações do dia concluídas</h3><p className="mt-2 text-xs leading-6 text-[#626e7a]">A saída já foi registrada. Confira os horários e as evidências da jornada.</p><button type="button" onClick={goToJourney} className="btn-secondary mt-4">Ver minha jornada<ArrowRight size={14} /></button></div> : <div className="space-y-5">
          <section className="space-y-2 rounded-lg border border-[#e2e6e9] bg-[#f8faf9] p-3" aria-label="Tipo de marcação">
            <label htmlFor="remote-record-type" className="block text-xs font-medium text-[#414d59]">Qual ponto você vai registrar agora?</label>
            <select id="remote-record-type" value={nextType ?? ''} disabled={busy} aria-describedby="remote-record-type-help" className="input-field w-full !text-[13px] max-[640px]:!text-base" onChange={event => {
              setSelectedRecordType(event.target.value as ClockRecordType);
              setPlanReviewed(false);
              setSkipPlan(false);
              setSubmitError(null);
            }}>
              {availableTypes.map(type => <option key={type} value={type}>{clockLabels[type]}</option>)}
            </select>
            <p id="remote-record-type-help" className="text-xs leading-5 text-[#626e7a]">Esqueceu um ponto anterior? Escolha a marcação atual e solicite o ajuste do horário esquecido. Não é necessário aguardar a aprovação para continuar.</p>
            {nextType && nextType !== context.data?.next_record_type && <p role="status" className="text-xs leading-5 text-amber-900">Os pontos anteriores ausentes continuarão pendentes de ajuste.</p>}
          </section>
          {!showingPlan && <section className="min-w-0 space-y-3" aria-label="Foto e localização do ponto">
            <div className="flex items-center justify-between gap-3">
              <h3 className="flex items-center gap-2 text-[13px] font-medium"><Camera size={16} className="text-[#626e7a]" />Foto do registro</h3>
              <span className={`text-xs ${cameraError ? 'text-amber-800' : cameraReady ? 'text-[#176e60]' : 'text-[#626e7a]'}`}>{cameraError ? 'Indisponível' : cameraReady ? 'Câmera pronta' : 'Preparando câmera'}</span>
            </div>

            <div className="relative mx-auto aspect-[4/3] w-full max-w-[min(24rem,42dvh)] overflow-hidden rounded-lg bg-[#18222b]">
              <video ref={attachCamera} autoPlay playsInline muted onLoadedData={() => setCameraReady(true)} className="h-full w-full scale-x-[-1] object-cover" />
              <canvas ref={canvasRef} className="hidden" />
              {cameraReady && !busy && <div aria-hidden="true" className="pointer-events-none absolute left-1/2 top-1/2 h-[72%] w-[48%] -translate-x-1/2 -translate-y-1/2 rounded-[50%] border border-white/40" />}
              {!cameraReady && !busy && <div role="status" className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-5 text-center text-white/85">
                {cameraError ? <CameraOff size={28} strokeWidth={1.5} /> : <LoaderCircle size={25} className="animate-spin motion-reduce:animate-none" />}
                <p className="text-xs">{cameraError ? 'A prévia aparecerá ao liberar a câmera.' : 'Aguardando acesso à câmera…'}</p>
              </div>}
              {busy && <div role="status" aria-live="polite" className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#18222b]/80 text-white"><LoaderCircle size={28} className="animate-spin motion-reduce:animate-none" /><p className="text-sm font-medium">Registrando seu ponto…</p></div>}
            </div>
            <p className="text-xs leading-5 text-[#626e7a]">Mantenha o rosto visível. A foto será capturada ao confirmar a marcação.</p>

            {cameraError && <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs leading-5 text-amber-900">
              {cameraError}
              <button type="button" disabled={busy} onClick={() => void startCamera()} className="mt-2 block font-medium underline underline-offset-4 disabled:opacity-50">Tentar acessar a câmera novamente</button>
            </div>}

            <div className={`flex items-start gap-2.5 rounded-lg border p-3 ${locationError ? 'border-amber-200 bg-amber-50' : 'border-[#e2e6e9] bg-[#f8faf9]'}`}>
              <MapPin size={16} className={`mt-0.5 shrink-0 ${locationError ? 'text-amber-800' : location ? 'text-[#176e60]' : 'text-[#626e7a]'}`} />
              <div className="min-w-0 text-xs leading-5">
                {locationError ? <div role="alert"><p className="text-amber-900">{locationError}</p><button type="button" disabled={busy} onClick={getLocation} className="mt-1 font-medium text-amber-900 underline underline-offset-4 disabled:opacity-50">Tentar obter localização novamente</button></div> : location ? <><p className="font-medium text-[#414d59]">Localização obtida</p><p className="text-[#626e7a]">{location.accuracy !== undefined && location.accuracy > 0 ? `Precisão aproximada de ${Math.round(location.accuracy)} m.` : 'Será vinculada ao registro de ponto.'}</p></> : <p role="status" className="text-[#626e7a]">Obtendo sua localização…</p>}
              </div>
              {location && <CheckCircle2 size={15} className="ml-auto mt-0.5 shrink-0 text-[#176e60]" />}
            </div>
          </section>}

          {!showingPlan && needsPlan && <section className="rounded-lg border border-[#dce8e2] bg-[#f5f9f7] p-3" aria-label="Resumo do planejamento"><div className="flex items-center justify-between gap-3"><h3 className="flex items-center gap-2 text-xs font-medium text-[#414d59]"><ClipboardList size={14} />{skipPlan ? 'Planejamento para depois' : 'Seu planejamento'}</h3><button type="button" disabled={busy} onClick={() => { setPlanReviewed(false); setSkipPlan(false); }} className="text-xs font-medium text-[#026666] underline-offset-4 hover:underline">{skipPlan ? 'Adicionar' : 'Editar'}</button></div><p className="mt-2 line-clamp-3 whitespace-pre-wrap break-words text-xs leading-6 text-[#626e7a]">{skipPlan ? 'Você poderá completar as atividades previstas em Jornada remota, após registrar a entrada.' : entryPlan}</p>{!skipPlan && entryPrints.length > 0 && <p className="mt-2 flex items-center gap-1.5 text-xs text-[#626e7a]"><Paperclip size={12} />{entryPrints.length} {entryPrints.length === 1 ? 'print será enviado junto' : 'prints serão enviados junto'}</p>}</section>}

          {showingPlan && <section className="min-w-0 space-y-3" aria-label="Planejamento da jornada">
            <label className="block text-xs font-medium text-[#414d59]">O que você vai realizar nesta jornada?
              <textarea className="input-field mt-2 min-h-28 w-full resize-y !text-[13px] !leading-6 max-[640px]:!text-base [@media(pointer:coarse)]:!text-base" maxLength={4000} value={entryPlan} disabled={busy} onChange={event => setEntryPlan(event.target.value)} placeholder="Ex.: concluir os chamados do projeto, revisar acessos e preparar a reunião com o cliente." />
            </label>
            <div className="flex justify-between gap-3 text-xs text-[#626e7a]"><span className={entryPlan.trim().length >= 10 ? 'inline-flex items-center gap-1 text-[#176e60]' : ''}>{entryPlan.trim().length >= 10 ? <><Check size={13} />Pronto para continuar</> : 'Pelo menos 10 caracteres'}</span><span className="shrink-0 tabular-nums">{entryPlan.length}/4000</span></div>
            <details className="group rounded-lg border border-[#e2e6e9]">
              <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-3 text-xs font-medium text-[#414d59] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#026666] [&::-webkit-details-marker]:hidden">
                <Paperclip size={14} className="shrink-0 text-[#626e7a]" />Anexar prints <span className="font-normal text-[#626e7a]">{entryPrints.length ? `(${entryPrints.length}/5)` : '(opcional)'}</span><ChevronDown size={15} className="ml-auto shrink-0 transition-transform group-open:rotate-180 motion-reduce:transition-none" />
              </summary>
              <div className="min-w-0 border-t border-[#e2e6e9] p-3"><RemoteWorkPrintPicker files={entryPrints} onChange={setEntryPrints} disabled={busy} /></div>
            </details>
            <p className="text-xs leading-5 text-[#626e7a]">Foto e localização serão solicitadas na próxima etapa.</p>
          </section>}
          {submitError && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs leading-6 text-red-800">{submitError}</p>}
        </div>}
        {!needsPlan && context.data && !context.data.session && context.data.requirement.reason === 'exempt' && <p className="mt-4 border-t border-[#e2e6e9] pt-3 text-xs leading-5 text-[#626e7a]">Você está dispensado do detalhamento nesta empresa. Registre seu ponto normalmente.</p>}
      </div>

      <footer className="shrink-0 border-t border-[#e2e6e9] bg-[#fafbfc] px-5 py-4 sm:px-6">
        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 sm:justify-start">
            <button type="button" onClick={onClose} disabled={busy} className="rounded-md px-1 py-2 text-xs font-medium text-[#626e7a] hover:text-[#27313c] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#026666] disabled:opacity-50">Cancelar</button>
            {needsPlan && <button type="button" disabled={busy} onClick={() => { if (showingPlan) { setSkipPlan(true); setPlanReviewed(true); } else { setPlanReviewed(false); setSkipPlan(false); } }} className="inline-flex items-center gap-1.5 rounded-md px-1 py-2 text-xs font-medium text-[#026666] underline-offset-4 enabled:hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#026666] disabled:opacity-50">{showingPlan ? 'Planejar depois' : <><ArrowLeft size={13} />Voltar ao planejamento</>}</button>}
          </div>
          <button type="button" onClick={() => { if (showingPlan) { setSkipPlan(false); setPlanReviewed(true); } else captureAndSubmit(); }} disabled={context.isError || (showingPlan ? entryPlan.trim().length < 10 || busy : !canRegister)} className="btn-primary min-h-11 w-full !rounded-md !text-[13px] sm:w-auto sm:min-w-48">
            {busy ? <LoaderCircle size={16} className="shrink-0 animate-spin motion-reduce:animate-none" /> : showingPlan ? <ArrowRight size={16} className="shrink-0" /> : <CheckCircle2 size={16} className="shrink-0" />}{busy ? 'Registrando…' : context.isPending ? 'Preparando…' : showingPlan ? 'Continuar para foto' : dayEnded ? 'Jornada encerrada' : nextType ? `Confirmar ${clockLabels[nextType].toLocaleLowerCase('pt-BR')}` : 'Confirmar ponto'}
          </button>
        </div>
      </footer>
      </>}
    </dialog>
  );
}
