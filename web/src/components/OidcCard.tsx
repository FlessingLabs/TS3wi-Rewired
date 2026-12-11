import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { KeySquare, Link2, Unlink } from 'lucide-react';
import { api, errorMessage } from '../api/client';
import { useAuth } from '../lib/auth';
import { useT } from '../i18n';
import { Badge, Button, Card, ConfirmDialog } from './ui';

/** Mein Konto → Anmeldung über OpenID Connect: Konto verknüpfen bzw. lösen. Nur sichtbar, wenn eingerichtet. */
export function OidcCard() {
  const { t } = useT();
  const { user, oidc, refresh } = useAuth();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const label = oidc.label;

  // Rückmeldung der Rückleitung (?oidc=linked / ?oidc_error=<Schlüssel>) einmal anzeigen
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const ok = q.get('oidc');
    const err = q.get('oidc_error');
    if (!ok && !err) return;
    window.history.replaceState(null, '', window.location.pathname);
    if (ok === 'linked') toast.success(t('account.oidc.linkedToast', { label }));
    else if (err) toast.error(/^[a-z]+\.[A-Za-z]+$/.test(err) ? t(err as Parameters<typeof t>[0]) : t('auth.oidcFailed'));
  }, [t, label]);

  if (!oidc.available || !user) return null;

  async function unlink() {
    setBusy(true);
    try {
      await api.post('/api/auth/oidc/unlink', {});
      toast.success(t('account.oidc.unlinkedToast'));
      setConfirm(false);
      await refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={<span className="flex items-center gap-2"><KeySquare className="h-4 w-4 text-indigo-400" /> {t('account.oidc.title', { label })}</span>}
      actions={user.oidcLinked
        ? <Button size="sm" variant="ghost" icon={Unlink} onClick={() => setConfirm(true)}>{t('account.oidc.unlink')}</Button>
        : <Button size="sm" variant="primary" icon={Link2} onClick={() => { window.location.href = '/api/auth/oidc/start?link=1'; }}>{t('account.oidc.link', { label })}</Button>}>
      <p className="text-sm text-slate-400">{t('account.oidc.intro', { label })}</p>
      <p className="mt-3">{user.oidcLinked ? <Badge tone="success" dot>{t('account.oidc.linked')}</Badge> : <Badge tone="neutral">{t('account.oidc.notLinked')}</Badge>}</p>
      <ConfirmDialog open={confirm} onClose={() => setConfirm(false)} onConfirm={unlink} loading={busy}
        title={t('account.oidc.unlinkConfirm', { label })} message={t('account.oidc.intro', { label })} confirmLabel={t('account.oidc.unlink')} />
    </Card>
  );
}
