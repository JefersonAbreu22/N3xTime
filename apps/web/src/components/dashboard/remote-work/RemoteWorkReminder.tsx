import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, BellRing } from 'lucide-react';
import { useAuthStore } from '../../../stores/authStore';
import { remoteWorkApi } from '../../../services/remoteWorkApi';
import { deliverRemoteReminder, desktopNotificationSupport, desktopRemindersEnabled, getRemoteWorkReminder, notificationPreferenceEvent, remoteNotificationScope, showRemoteReminder } from './remoteWorkNotifications';

export default function RemoteWorkReminder() {
  const auth = useAuthStore();
  const location = useLocation();
  const navigate = useNavigate();
  const [revision, setRevision] = useState(0);
  const query = useQuery({ queryKey: ['remote-work', auth.user?.company?.id, 'reminder'], queryFn: () => remoteWorkApi.mine(), enabled: Boolean(auth.token && auth.user?.remote_clock_in_enabled && auth.user?.requires_time_tracking !== false), refetchInterval: 30_000, refetchIntervalInBackground: true, retry: false });
  const scope = auth.user ? remoteNotificationScope(auth.user.company.id, auth.user.id) : '';
  const reminder = useMemo(() => getRemoteWorkReminder(query.data?.session), [query.data?.session]);
  useEffect(() => {
    const refresh = () => setRevision(value => value + 1);
    for (const event of ['focus', 'storage', notificationPreferenceEvent]) window.addEventListener(event, refresh);
    const receive = (event: MessageEvent) => {
      if (event.data?.type !== 'REMOTE_WORK_REMINDER' || event.data.scope !== scope || typeof event.data.href !== 'string') return;
      const url = new URL(event.data.href, window.location.origin);
      if (url.origin === window.location.origin && url.pathname === '/dashboard/remote-work') navigate(`${url.pathname}${url.search}${url.hash}`);
    };
    navigator.serviceWorker?.addEventListener('message', receive);
    return () => { for (const event of ['focus', 'storage', notificationPreferenceEvent]) window.removeEventListener(event, refresh); navigator.serviceWorker?.removeEventListener('message', receive); };
  }, [navigate, scope]);
  useEffect(() => {
    if (!reminder || !scope || query.isError || !query.data?.policy.desktop_notifications_enabled || !desktopNotificationSupport() || Notification.permission !== 'granted' || !desktopRemindersEnabled(scope)) return;
    // No system alert when the employee is already looking at the relevant page.
    if (document.visibilityState === 'visible' && location.pathname === '/dashboard/remote-work') return;
    let cancelled = false;
    const send = async () => {
      if (cancelled || !desktopRemindersEnabled(scope) || !useAuthStore.getState().token || useAuthStore.getState().user?.id !== auth.user?.id || useAuthStore.getState().user?.company.id !== auth.user?.company.id) return;
      await deliverRemoteReminder(localStorage, scope, reminder, query.data!.policy.reminder_minutes, async () => {
        await showRemoteReminder(scope, reminder, () => !cancelled && desktopRemindersEnabled(scope) && useAuthStore.getState().user?.id === auth.user?.id && useAuthStore.getState().user?.company.id === auth.user?.company.id);
      });
    };
    const deliver = () => navigator.locks ? navigator.locks.request(`remote-work-reminder:${scope}`, send) : send();
    void deliver().catch(() => { /* In-app reminder remains available when the OS cannot notify. */ });
    return () => { cancelled = true; };
  }, [auth.user?.company.id, auth.user?.id, location.pathname, location.search, query.data, query.isError, reminder, revision, scope]);
  if (!reminder || location.pathname.includes('/remote-work')) return null;
  return <aside className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#d1e4d8] bg-[#f0f9f3] p-4" aria-label="Aviso da jornada remota"><span className="flex items-center gap-3 text-xs font-medium text-[#4a755a]"><BellRing size={18} className="shrink-0" />{reminder.title}</span><Link to={reminder.href} className="inline-flex items-center gap-2 text-xs font-semibold text-[#117c72]">{reminder.label} <ArrowRight size={14} /></Link></aside>;
}
