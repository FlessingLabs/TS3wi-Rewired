import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CloudUpload, ExternalLink, Link2Off, LogIn, PlugZap } from 'lucide-react';
import { api, errorMessage } from '../api/client';
import type { OffsiteSettings, OffsiteTarget } from '../api/types';
import { useAuth } from '../lib/auth';
import { formatBytes, formatRelative } from '../lib/format';
import { useT } from '../i18n';
import { Alert, Badge, Button, Card, Field, FullPageSpinner, StatusText, Toggle } from './ui';

type Form = Omit<OffsiteSettings, 'status' | 'gdriveAuth'>;

/** Externe Backup-Ziele (fl4): Google Drive und FTP/FTPS. */
export function OffsiteCard() {
  const { can } = useAuth(); const isAdmin = can('system.manage');
  const { t } = useT();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['backups', 'offsite'], queryFn: () => api.get<OffsiteSettings>('/api/backups/offsite') });
  const [form, setForm] = useState<Form | null>(null);
  const [auth, setAuth] = useState<OffsiteSettings['gdriveAuth']>(null);
  const data = q.data;
  const f: Form | null = form ?? (data ? { uploadBackups: data.uploadBackups, uploadSnapshots: data.uploadSnapshots, gdrive: data.gdrive, ftp: data.ftp } : null);
  const inv = () => qc.invalidateQueries({ queryKey: ['backups', 'offsite'] });

  useEffect(() => { if (data?.gdriveAuth) setAuth(data.gdriveAuth); }, [data?.gdriveAuth]);

  const save = useMutation({
    mutationFn: () => api.put<OffsiteSettings>('/api/backups/offsite', f),
    onSuccess: (d) => { toast.success(t('offsite.saved')); setForm(null); qc.setQueryData(['backups', 'offsite'], d); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const test = useMutation({
    mutationFn: (target: OffsiteTarget) => api.post<{ ok: boolean; files: number; size: number }>('/api/backups/offsite/test', { target }),
    onSuccess: (r) => toast.success(t('offsite.testOk', { files: r.files, size: formatBytes(r.size) })),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const startAuth = useMutation({
    mutationFn: () => api.post<{ auth: NonNullable<OffsiteSettings['gdriveAuth']> }>('/api/backups/offsite/gdrive/auth'),
    onSuccess: (r) => setAuth(r.auth),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const disconnect = useMutation({
    mutationFn: () => api.post<OffsiteSettings>('/api/backups/offsite/gdrive/disconnect'),
    onSuccess: (d) => { toast.success(t('offsite.gdriveDisconnected')); setForm(null); setAuth(null); qc.setQueryData(['backups', 'offsite'], d); },
    onError: (e) => toast.error(errorMessage(e)),
  });

  // Während der Google-Anmeldung regelmäßig nachfragen
  useEffect(() => {
    if (!auth) return undefined;
    let stop = false;
    const tick = async () => {
      if (stop) return;
      try {
        const r = await api.get<{ state: string; account?: string; error?: string }>('/api/backups/offsite/gdrive/auth');
        if (stop) return;
        if (r.state === 'connected') { toast.success(t('offsite.gdriveConnected', { account: r.account || 'Google' })); setAuth(null); setForm(null); inv(); return; }
        if (r.state === 'expired' || r.state === 'denied' || r.state === 'failed' || r.state === 'idle') { if (r.state !== 'idle') toast.error(t(`offsite.auth.${r.state}`, { error: r.error || '' })); setAuth(null); return; }
      } catch (e) { toast.error(errorMessage(e)); }
      timer = window.setTimeout(tick, Math.max(5, auth.interval) * 1000);
    };
    let timer = window.setTimeout(tick, Math.max(5, auth.interval) * 1000);
    return () => { stop = true; window.clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth]);

  if (q.isLoading || !f || !data) return <Card title={t('offsite.title')}><FullPageSpinner /></Card>;
  const disabled = !isAdmin;
  const set = (patch: Partial<Form>) => setForm({ ...f, ...patch });
  const setG = (patch: Partial<Form['gdrive']>) => set({ gdrive: { ...f.gdrive, ...patch } });
  const setF = (patch: Partial<Form['ftp']>) => set({ ftp: { ...f.ftp, ...patch } });

  const statusLine = (target: OffsiteTarget) => {
    const s = data.status[target];
    if (!s) return <p className="text-xs text-slate-500">{t('offsite.noUploadYet')}</p>;
    return (
      <p className="text-xs text-slate-400">
        {t('offsite.lastUpload')}: <StatusText tone={s.ok ? 'success' : 'danger'}>{s.ok ? t('system.upd.success') : t('system.upd.failed')}</StatusText> {formatRelative(s.at)}
        <span className="block font-mono text-[11px] text-slate-500">{s.file}</span>
        {s.error && <StatusText tone="danger" className="block">{s.error}</StatusText>}
      </p>
    );
  };

  return (
    <Card title={<span className="flex items-center gap-2"><CloudUpload className="h-4 w-4 text-indigo-400" /> {t('offsite.title')}</span>} subtitle={t('offsite.sub')}>
      <div className="space-y-5">
        <div className="space-y-3">
          <Toggle checked={f.uploadBackups} onChange={(v) => set({ uploadBackups: v })} disabled={disabled} label={t('offsite.uploadBackups')} />
          <Toggle checked={f.uploadSnapshots} onChange={(v) => set({ uploadSnapshots: v })} disabled={disabled} label={t('offsite.uploadSnapshots')} />
        </div>

        {/* Google Drive */}
        <section className="space-y-3 border-t border-slate-800/60 pt-4">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-100">Google Drive</h3>
            {data.gdrive.connected ? <Badge tone="success">{data.gdrive.account || t('offsite.connected')}</Badge> : <Badge tone="neutral">{t('offsite.notConnected')}</Badge>}
          </div>
          <Toggle checked={f.gdrive.enabled} onChange={(v) => setG({ enabled: v })} disabled={disabled} label={t('offsite.enable')} />
          <Field label="Client-ID"><input className="input font-mono text-xs" value={f.gdrive.clientId} disabled={disabled} onChange={(e) => setG({ clientId: e.target.value })} placeholder="…apps.googleusercontent.com" autoComplete="off" /></Field>
          <Field label="Client-Secret"><input className="input font-mono text-xs" type="password" value={f.gdrive.clientSecret} disabled={disabled} onChange={(e) => setG({ clientSecret: e.target.value })} autoComplete="new-password" /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={t('offsite.folder')}><input className="input" value={f.gdrive.folderName} disabled={disabled} onChange={(e) => setG({ folderName: e.target.value })} /></Field>
            <Field label={t('offsite.keep')} hint={t('offsite.keepHint')}><input className="input" type="number" min={0} max={1000} value={f.gdrive.keep} disabled={disabled} onChange={(e) => setG({ keep: Number(e.target.value) })} /></Field>
          </div>
          <p className="text-xs text-slate-500">{t('offsite.gdriveHelp')}</p>
          {auth && (
            <Alert tone="accent" compact>
              <p>{t('offsite.authStep')}</p>
              <p className="mt-1"><a className="inline-flex items-center gap-1 text-indigo-300 underline" href={auth.verificationUrl} target="_blank" rel="noreferrer noopener">{auth.verificationUrl} <ExternalLink className="h-3 w-3" /></a></p>
              <p className="mt-1 font-mono text-lg tracking-widest text-slate-100">{auth.userCode}</p>
              <p className="text-xs text-slate-400">{t('offsite.authWaiting')}</p>
            </Alert>
          )}
          {isAdmin && (
            <div className="flex flex-wrap justify-end gap-2">
              {data.gdrive.connected && <Button size="sm" variant="ghost" icon={Link2Off} loading={disconnect.isPending} onClick={() => disconnect.mutate()}>{t('offsite.disconnect')}</Button>}
              {data.gdrive.connected && <Button size="sm" icon={PlugZap} loading={test.isPending && test.variables === 'gdrive'} onClick={() => test.mutate('gdrive')}>{t('offsite.test')}</Button>}
              <Button size="sm" icon={LogIn} disabled={Boolean(form) || !data.gdrive.clientId || !data.gdrive.clientSecret} title={form ? t('offsite.saveFirst') : undefined} loading={startAuth.isPending} onClick={() => startAuth.mutate()}>{data.gdrive.connected ? t('offsite.reconnect') : t('offsite.connect')}</Button>
            </div>
          )}
          {statusLine('gdrive')}
        </section>

        {/* FTP */}
        <section className="space-y-3 border-t border-slate-800/60 pt-4">
          <h3 className="text-sm font-semibold text-slate-100">FTP</h3>
          <Toggle checked={f.ftp.enabled} onChange={(v) => setF({ enabled: v })} disabled={disabled} label={t('offsite.enable')} />
          <div className="grid grid-cols-3 gap-3">
            <Field label={t('offsite.protocol')}>
              <select className="input" value={f.ftp.protocol} disabled={disabled} onChange={(e) => { const p = e.target.value as Form['ftp']['protocol']; setF({ protocol: p, port: p === 'ftps-implicit' ? 990 : f.ftp.port === 990 ? 21 : f.ftp.port }); }}>
                <option value="ftps">{t('offsite.proto.ftps')}</option>
                <option value="ftps-implicit">{t('offsite.proto.implicit')}</option>
                <option value="ftp">{t('offsite.proto.ftp')}</option>
              </select>
            </Field>
            <Field label={t('offsite.host')}><input className="input" value={f.ftp.host} disabled={disabled} onChange={(e) => setF({ host: e.target.value })} placeholder="ftp.example.org" /></Field>
            <Field label="Port"><input className="input" type="number" min={1} max={65535} value={f.ftp.port} disabled={disabled} onChange={(e) => setF({ port: Number(e.target.value) })} /></Field>
            <Field label={t('offsite.user')}><input className="input" value={f.ftp.user} disabled={disabled} onChange={(e) => setF({ user: e.target.value })} autoComplete="off" /></Field>
            <Field label={t('offsite.password')}><input className="input" type="password" value={f.ftp.password} disabled={disabled} onChange={(e) => setF({ password: e.target.value })} autoComplete="new-password" /></Field>
            <Field label={t('offsite.keep')} hint={t('offsite.keepHint')}><input className="input" type="number" min={0} max={1000} value={f.ftp.keep} disabled={disabled} onChange={(e) => setF({ keep: Number(e.target.value) })} /></Field>
            <Field label={t('offsite.dir')} hint={t('offsite.dirHint')} className="col-span-3"><input className="input font-mono text-xs" value={f.ftp.dir} disabled={disabled} onChange={(e) => setF({ dir: e.target.value })} /></Field>
          </div>
          {f.ftp.protocol === 'ftp' && <Alert tone="warning" compact>{t('offsite.ftpPlain')}</Alert>}
          {f.ftp.protocol !== 'ftp' && <Toggle checked={f.ftp.insecureTls} onChange={(v) => setF({ insecureTls: v })} disabled={disabled} label={t('offsite.insecureTls')} description={t('offsite.insecureTlsHint')} />}
          {isAdmin && (
            <div className="flex justify-end">
              <Button size="sm" icon={PlugZap} disabled={Boolean(form)} title={form ? t('offsite.saveFirst') : undefined} loading={test.isPending && test.variables === 'ftp'} onClick={() => test.mutate('ftp')}>{t('offsite.test')}</Button>
            </div>
          )}
          {statusLine('ftp')}
        </section>

        {isAdmin && (
          <div className="flex justify-end gap-2 border-t border-slate-800/60 pt-4">
            {form && <Button variant="ghost" onClick={() => setForm(null)}>{t('common.cancel')}</Button>}
            <Button variant="primary" loading={save.isPending} disabled={!form} onClick={() => save.mutate()}>{t('offsite.save')}</Button>
          </div>
        )}
      </div>
    </Card>
  );
}
