import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { toast } from 'sonner';
import { Check, ChevronDown, Server } from 'lucide-react';
import * as RMenu from '@radix-ui/react-dropdown-menu';
import { api, errorMessage } from '../api/client';
import type { ServerStatus } from '../api/types';
import { useT } from '../i18n';
import { Spinner } from './ui';

/**
 * Auswahl des virtuellen Servers in der Kopfleiste. Der Wechsel gilt für das ganze Webinterface
 * (eine gemeinsame ServerQuery-Verbindung); danach werden alle Daten neu geladen.
 */
export function ServerSwitcher({ status, canSwitch }: { status?: ServerStatus; canSwitch: boolean }) {
  const { t } = useT();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const servers = status?.servers ?? [];
  const currentId = status?.current?.virtualserverId != null ? String(status.current.virtualserverId) : (status?.query.sid ?? null);
  const current = servers.find((v) => v.id === currentId);
  const label = current?.name || (status?.current?.virtualserverName ? String(status.current.virtualserverName) : t('layout.defaultServer'));

  async function switchTo(sid: string, name: string) {
    if (sid === currentId || busy) return;
    setBusy(sid);
    try {
      await api.post(`/api/server/virtualservers/${sid}/use`);
      // Warten, bis die Verbindung mit dem neuen Server steht (max. ~15 s)
      for (let i = 0; i < 30; i++) {
        const s = await api.get<ServerStatus>('/api/server/status').catch(() => null);
        if (s?.query.connected && String(s.current?.virtualserverId ?? '') === sid) break;
        await new Promise((r) => setTimeout(r, 500));
      }
      await qc.invalidateQueries();
      toast.success(t('switcher.switched', { name }));
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  }

  if (servers.length <= 1 || !canSwitch) {
    return (
      <div className="hidden min-w-0 items-center gap-2 text-sm text-slate-300 md:flex" title={label}>
        <Server className="h-4 w-4 shrink-0 text-slate-500" aria-hidden />
        <span className="max-w-[220px] truncate">{label}</span>
      </div>
    );
  }

  return (
    <RMenu.Root modal={false}>
      <RMenu.Trigger asChild>
        <button type="button" className="flex h-9 min-w-0 items-center gap-2 rounded-control border border-slate-400/15 bg-slate-900/70 px-3 text-sm text-slate-200 transition-colors hover:border-slate-700" aria-label={t('switcher.label')} title={t('switcher.label')}>
          {busy ? <Spinner className="h-4 w-4 text-indigo-400" /> : <Server className="h-4 w-4 shrink-0 text-indigo-300" aria-hidden />}
          <span className="max-w-[140px] truncate sm:max-w-[220px]">{label}</span>
          {current && <span className="hidden text-2xs text-slate-500 sm:inline">{current.clientsonline - current.queryclientsonline}/{current.maxclients}</span>}
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" aria-hidden />
        </button>
      </RMenu.Trigger>
      <RMenu.Portal>
        <RMenu.Content align="start" sideOffset={6} collisionPadding={8} className="menu-content min-w-[260px]">
          <RMenu.Label className="px-2.5 pb-1 pt-1.5 text-2xs font-semibold uppercase tracking-wider text-slate-500">{t('switcher.title')}</RMenu.Label>
          {servers.map((v) => {
            const active = v.id === currentId;
            const online = v.status === 'online';
            return (
              <RMenu.Item key={v.id} className={clsx('menu-item', !online && 'opacity-60')} disabled={!online || Boolean(busy)} onSelect={() => { void switchTo(v.id, v.name); }}>
                <span className={clsx('h-2 w-2 shrink-0 rounded-full', online ? 'bg-emerald-400' : 'bg-slate-600')} aria-hidden />
                <span className="min-w-0 flex-1 truncate">{v.name}</span>
                <span className="text-2xs text-slate-500">{online ? `${v.clientsonline - v.queryclientsonline}/${v.maxclients}` : t('switcher.offline')} · {v.port}</span>
                {busy === v.id ? <Spinner className="h-3.5 w-3.5 text-indigo-400" /> : active ? <Check className="h-3.5 w-3.5 text-indigo-300" aria-hidden /> : <span className="w-3.5" />}
              </RMenu.Item>
            );
          })}
          <RMenu.Separator className="menu-separator" />
          <p className="px-2.5 py-1.5 text-2xs text-slate-500">{t('switcher.hint')}</p>
        </RMenu.Content>
      </RMenu.Portal>
    </RMenu.Root>
  );
}
