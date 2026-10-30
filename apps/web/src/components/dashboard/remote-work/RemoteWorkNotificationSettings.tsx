import { useEffect, useState } from 'react';
import { BellOff, BellRing, CheckCheck } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuthStore } from '../../../stores/authStore';
import type { RemoteWorkPolicy } from '../../../services/remoteWorkApi';
import { desktopNotificationSupport, desktopRemindersEnabled, notificationPreferenceEvent, remoteNotificationRegistration, remoteNotificationScope, setDesktopRemindersEnabled, showRemoteReminder } from './remoteWorkNotifications';

export default function RemoteWorkNotificationSettings({ policy }: { policy: RemoteWorkPolicy }) {
  const user = useAuthStore(state => state.user);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const refresh = () => setRevision(value => value + 1);
    for (const event of ['focus', 'storage', notificationPreferenceEvent]) window.addEventListener(event, refresh);
    return () => { for (const event of ['focus', 'storage', notificationPreferenceEvent]) window.removeEventListener(event, refresh); };
  }, []);
  if (!user || !policy.desktop_notifications_enabled) return null;
  const scope = remoteNotificationScope(user.company.id, user.id);
  const supported = desktopNotificationSupport();
  const permission = supported ? Notification.permission : 'denied';
  const enabled = supported && permission === 'granted' && desktopRemindersEnabled(scope);
  const enable = async () => {
    setBusy(true);
    try {
      const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
      if (permission !== 'granted') { toast('Os avisos dentro do N3xTime continuam disponíveis. Você pode liberar as notificações nas permissões do site.'); return; }
      await remoteNotificationRegistration();
      setDesktopRemindersEnabled(scope, true);
      toast.success('Lembretes ativados neste navegador para esta empresa.');
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Não foi possível ativar os lembretes.'); }
    finally { setBusy(false); setRevision(value => value + 1); }
  };
  const disable = async () => {
    try {
      setDesktopRemindersEnabled(scope, false);
      const registration = await navigator.serviceWorker.getRegistration('/remote-work-notifications/');
      for (const notification of await registration?.getNotifications() ?? []) if (notification.data?.scope === scope) notification.close();
    } catch { toast('Preferência atualizada. Confira as permissões de armazenamento do navegador.'); }
  };
  const test = async () => {
    setBusy(true);
    try { await showRemoteReminder(scope, { key: 'test', title: 'N3xTime · Lembretes ativados', body: 'Quando houver uma etapa pendente, você poderá voltar à sua jornada por este aviso.', href: '/dashboard/remote-work?view=mine', label: 'Abrir minha jornada' }); toast.success('Aviso de teste enviado ao navegador. Confira a central de notificações do sistema.'); }
    catch { toast.error('Não foi possível exibir o aviso. Confira as permissões do site e do sistema.'); }
    finally { setBusy(false); }
  };
  return <section data-revision={revision} className="surface-panel flex flex-wrap items-center justify-between gap-4 rounded-xl p-4" aria-label="Lembretes neste navegador">
    <div className="flex max-w-2xl items-start gap-3"><span className="rounded-xl bg-[#edf6f0] p-2.5 text-[#438165]">{enabled ? <BellRing size={18} /> : <BellOff size={18} />}</span><div><h2 className="text-sm font-semibold text-[#27313c]">{enabled ? 'Lembretes ativos neste navegador' : 'Notificações no navegador'}</h2><p className="mt-1 text-xs leading-6 text-[#626e7a]">{!supported ? 'Este navegador ou endereço não permite notificações do sistema. Use um navegador compatível em HTTPS. Os avisos dentro do N3xTime continuam disponíveis.' : permission === 'denied' ? 'As notificações estão bloqueadas nas permissões deste site. Libere-as no navegador para receber os lembretes na área de trabalho.' : 'Receba um aviso na área de trabalho e clique para abrir a pendência. Mantenha o N3xTime aberto, mesmo minimizado. O modo Não Perturbe pode silenciar os avisos.'}</p></div></div>
    <div className="flex flex-wrap gap-2">{enabled ? <><button type="button" className="btn-ghost text-xs" disabled={busy} onClick={() => { void test(); }}><CheckCheck size={14} />Testar aviso</button><button type="button" className="btn-secondary text-xs" onClick={() => { void disable(); }}>Desativar neste navegador</button></> : <button type="button" className="btn-primary text-xs" disabled={!supported || permission === 'denied' || busy} onClick={() => { void enable(); }}><BellRing size={14} />{busy ? 'Preparando…' : 'Ativar lembretes neste navegador'}</button>}</div>
  </section>;
}
