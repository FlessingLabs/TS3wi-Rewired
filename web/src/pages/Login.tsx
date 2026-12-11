import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'sonner';
import { useNavigate } from 'react-router';
import { ArrowLeft, Fingerprint, Headphones, KeySquare, LogIn, ShieldCheck } from 'lucide-react';
import { isUserCancel, passkeysSupported, signInWithPasskey } from '../lib/webauthn';
import { useAuth } from '../lib/auth';
import { errorMessage } from '../api/client';
import { useT } from '../i18n';
import { Button, Field, Alert } from '../components/ui';

export default function LoginPage() {
  const { login, loginMfa, applyLogin, passkeysAvailable, oidc } = useAuth();
  const { t } = useT();
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [ticket, setTicket] = useState<string | null>(null); // zweiter Schritt aktiv
  const [code, setCode] = useState('');
  const [passkeyStep, setPasskeyStep] = useState(false); // Konto hat Passkeys → im zweiten Schritt anbieten
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const showPasskey = passkeysAvailable && passkeysSupported();

  // Rückmeldung der OIDC-Rückleitung (?oidc_error=<Schlüssel>) einmal anzeigen und aus der Adresse entfernen
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const key = q.get('oidc_error');
    if (!key) return;
    window.history.replaceState(null, '', window.location.pathname);
    setError(/^[a-z]+\.[A-Za-z]+$/.test(key) ? t(key as Parameters<typeof t>[0]) : t('auth.oidcFailed'));
  }, [t]);

  async function signInPasskey(mfaTicket?: string) {
    setError(null);
    setPasskeyBusy(true);
    try {
      const res = applyLogin(await signInWithPasskey(mfaTicket));
      if (res.user) navigate('/', { replace: true });
    } catch (err) {
      if (!isUserCancel(err)) setError(errorMessage(err));
      if ((err as { data?: { key?: string } })?.data?.key === 'auth.mfaTicketExpired') { setTicket(null); setPassword(''); }
    } finally {
      setPasskeyBusy(false);
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await login(username.trim(), password);
      if (res.mfaRequired && res.ticket) { setTicket(res.ticket); setCode(''); setPasskeyStep(Boolean(res.passkeyAvailable)); return; }
      navigate('/', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  async function onSubmitMfa(e: FormEvent) {
    e.preventDefault();
    if (!ticket) return;
    setError(null);
    setLoading(true);
    try {
      const res = await loginMfa(ticket, code.trim());
      if (res.mfa === 'recovery') toast.warning(t('auth.mfaRecoveryUsed', { count: res.recoveryCodesLeft ?? 0 }));
      navigate('/', { replace: true });
    } catch (err) {
      const msg = errorMessage(err);
      setError(msg);
      // Ticket abgelaufen → zurück zu Schritt 1
      if ((err as { data?: { key?: string } })?.data?.key === 'auth.mfaTicketExpired') { setTicket(null); setPassword(''); }
    } finally {
      setLoading(false);
    }
  }

  if (ticket) {
    return (
      <AuthShell title={t('auth.mfaTitle')} subtitle={t('auth.mfaSubtitle')}>
        <form onSubmit={onSubmitMfa} className="space-y-4">
          <Field label={t('auth.mfaCode')} htmlFor="mfa-code">
            <input id="mfa-code" className="input font-mono text-lg tracking-[0.25em]" autoComplete="one-time-code" inputMode="text" autoFocus value={code} onChange={(e) => setCode(e.target.value)} required maxLength={20} />
          </Field>
          {error && <Alert tone="danger" compact>{error}</Alert>}
          <Button type="submit" variant="primary" className="w-full" loading={loading} icon={ShieldCheck}>{t('auth.mfaVerify')}</Button>
          {passkeyStep && showPasskey && <Button type="button" className="w-full" loading={passkeyBusy} icon={Fingerprint} onClick={() => signInPasskey(ticket)}>{t('auth.mfaUsePasskey')}</Button>}
          <button type="button" className="flex w-full items-center justify-center gap-1 text-xs text-slate-400 hover:text-slate-200" onClick={() => { setTicket(null); setError(null); }}><ArrowLeft className="h-3 w-3" /> {t('auth.mfaBack')}</button>
        </form>
      </AuthShell>
    );
  }

  return (
    <AuthShell title={t('auth.signInTitle')} subtitle={t('auth.signInSubtitle')}>
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label={t('auth.username')} htmlFor="username">
          <input id="username" className="input" autoComplete="username" autoFocus value={username} onChange={(e) => setUsername(e.target.value)} required />
        </Field>
        <Field label={t('auth.password')} htmlFor="password">
          <input id="password" type="password" className="input" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </Field>
        {error && <Alert tone="danger" compact>{error}</Alert>}
        <Button type="submit" variant="primary" className="w-full" loading={loading} icon={LogIn}>{t('auth.signIn')}</Button>
      </form>
      {(showPasskey || oidc.available) && (
        <div className="mt-4 space-y-2 border-t border-slate-800/60 pt-4">
          {oidc.available && <Button type="button" className="w-full" icon={KeySquare} onClick={() => { window.location.href = '/api/auth/oidc/start'; }}>{t('auth.signInOidc', { label: oidc.label })}</Button>}
          {showPasskey && <Button type="button" className="w-full" loading={passkeyBusy} icon={Fingerprint} onClick={() => signInPasskey()}>{t('auth.signInPasskey')}</Button>}
        </div>
      )}
    </AuthShell>
  );
}

export function AuthShell({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  const { t } = useT();
  return (
    <div className="flex min-h-full items-center justify-center px-4 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-500 text-white"><Headphones className="h-6 w-6" /></div>
          <h1 className="text-xl font-semibold text-slate-50">{t('layout.appName')}</h1>
          <p className="text-sm text-slate-400">{title}</p>
        </div>
        <div className="card p-6">
          {subtitle && <p className="mb-4 text-sm text-slate-400">{subtitle}</p>}
          {children}
        </div>
      </div>
    </div>
  );
}
