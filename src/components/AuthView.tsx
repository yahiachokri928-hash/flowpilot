import { useState, type FormEvent } from 'react';
import { ArrowRight, KeyRound, Loader2 } from 'lucide-react';
import type { Organization, PublicUser } from '../../shared/types.ts';
import { apiFetch, ApiError } from '../lib/api.ts';

interface AuthSessionPayload {
  token: string;
  user: PublicUser;
  organization: Organization;
}

type AuthMode = 'login' | 'register' | 'forgot' | 'reset';

export function AuthView({
  onAuthenticated,
  onNotify,
}: {
  onAuthenticated: (payload: AuthSessionPayload) => void;
  onNotify: (kind: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [mode, setMode] = useState<AuthMode>('login');
  const [name, setName] = useState('');
  const [organizationName, setOrganizationName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [demoBusy, setDemoBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoNote, setInfoNote] = useState<string | null>(null);
  const [imgFailed, setImgFailed] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfoNote(null);
    setBusy(true);
    try {
      if (mode === 'login') {
        const res = await apiFetch<AuthSessionPayload>('/api/auth/login', {
          method: 'POST',
          json: { email, password },
        });
        onAuthenticated(res);
      } else if (mode === 'register') {
        const res = await apiFetch<AuthSessionPayload>('/api/auth/register', {
          method: 'POST',
          json: { name, email, password, organizationName },
        });
        onNotify('success', 'Workspace created with starter workflows.');
        onAuthenticated(res);
      } else if (mode === 'forgot') {
        const res = await apiFetch<{ ok: boolean; message: string; resetToken?: string }>(
          '/api/auth/forgot-password',
          { method: 'POST', json: { email } }
        );
        setInfoNote(res.message);
        if (res.resetToken) {
          setResetToken(res.resetToken);
          setMode('reset');
        }
      } else if (mode === 'reset') {
        const res = await apiFetch<{ ok: boolean; message: string }>('/api/auth/reset-password', {
          method: 'POST',
          json: { token: resetToken, newPassword },
        });
        onNotify('success', res.message);
        setPassword('');
        setNewPassword('');
        setMode('login');
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to complete request.');
    } finally {
      setBusy(false);
    }
  };

  const handleDemoLaunch = async () => {
    setError(null);
    setDemoBusy(true);
    try {
      const res = await apiFetch<AuthSessionPayload>('/api/auth/demo', { method: 'POST' });
      onNotify('success', 'Launched isolated sandbox workspace.');
      onAuthenticated(res);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to launch sandbox workspace.');
    } finally {
      setDemoBusy(false);
    }
  };

  return (
    <div className="min-h-screen grid lg:grid-cols-2 bg-white">
      {/* Left architectural image column */}
      <div className="hidden lg:flex relative overflow-hidden bg-[#0F172A] items-stretch">
        {!imgFailed ? (
          <img
            src="/src/assets/images/auth_architecture_visual_1798154414151.jpg"
            alt="Layered frosted glass architectural flow structure"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-cover opacity-85"
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-[#0F172A] via-[#1E293B] to-[#1D4ED8]/40" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-[#0F172A]/90 via-[#0F172A]/35 to-[#0F172A]/20 flex flex-col justify-between p-12 text-white">
          <div className="flex items-center gap-2.5">
            <svg width="26" height="26" viewBox="0 0 28 28" fill="none" aria-hidden="true">
              <rect width="28" height="28" rx="6" fill="#FFFFFF" fillOpacity="0.14" />
              <path d="M7 9.5H14.5L17.5 14L21 14" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M7 18.5H13L15.5 14" stroke="#93C5FD" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              <circle cx="7" cy="9.5" r="2" fill="#FFFFFF" />
              <circle cx="7" cy="18.5" r="2" fill="#93C5FD" />
              <circle cx="21" cy="14" r="2" fill="#FFFFFF" />
            </svg>
            <span className="font-display text-lg font-semibold tracking-tight">FlowPilot</span>
          </div>

          <div className="max-w-md space-y-4">
            <h1 className="text-3xl font-semibold tracking-tight leading-tight text-white">
              Orchestrate automated workflows with complete visibility.
            </h1>
            <p className="text-sm text-slate-200 leading-relaxed">
              Design directed execution graphs, verify dependencies before launch, stream node-level traces in real time, and draft new pipelines with Gemini.
            </p>
            <div className="pt-4 border-t border-white/15 flex items-center gap-6 text-xs text-slate-300 tabular-nums">
              <span>DAG validation</span>
              <span aria-hidden="true">·</span>
              <span>Retries &amp; timeouts</span>
              <span aria-hidden="true">·</span>
              <span>Live WebSocket logs</span>
            </div>
          </div>
        </div>
      </div>

      {/* Right form column */}
      <div className="flex flex-col justify-center px-6 py-12 sm:px-14 lg:px-20 bg-[#FFFFFF]">
        <div className="w-full max-w-md mx-auto">
          <div className="lg:hidden flex items-center gap-2 mb-8">
            <svg width="24" height="24" viewBox="0 0 28 28" fill="none" aria-hidden="true">
              <rect width="28" height="28" rx="6" fill="#0F172A" />
              <path d="M7 9.5H14.5L17.5 14L21 14" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M7 18.5H13L15.5 14" stroke="#60A5FA" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="font-display text-lg font-semibold tracking-tight text-[#0F172A]">FlowPilot</span>
          </div>

          <div className="mb-8">
            <h2 className="text-2xl font-semibold tracking-tight text-[#0F172A]">
              {mode === 'login' && 'Sign in to FlowPilot'}
              {mode === 'register' && 'Create your workspace'}
              {mode === 'forgot' && 'Reset your password'}
              {mode === 'reset' && 'Set a new password'}
            </h2>
            <p className="mt-1.5 text-sm text-slate-500">
              {mode === 'login' && 'Access your workflows, live execution monitors, and integrations.'}
              {mode === 'register' && 'Start with a private organization and three editable starter pipelines.'}
              {mode === 'forgot' && 'Enter your account email to generate a single-use recovery token.'}
              {mode === 'reset' && 'Paste the recovery token and choose a new password.'}
            </p>
          </div>

          {/* Mode tabs */}
          {(mode === 'login' || mode === 'register') && (
            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg mb-6">
              <button
                type="button"
                onClick={() => { setMode('login'); setError(null); setInfoNote(null); }}
                className={`py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  mode === 'login' ? 'bg-white text-[#0F172A] shadow-xs' : 'text-slate-600 hover:text-[#0F172A]'
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => { setMode('register'); setError(null); setInfoNote(null); }}
                className={`py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  mode === 'register' ? 'bg-white text-[#0F172A] shadow-xs' : 'text-slate-600 hover:text-[#0F172A]'
                }`}
              >
                Create Account
              </button>
            </div>
          )}

          {error && (
            <div className="mb-4 px-3.5 py-2.5 text-sm text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] rounded-lg">
              {error}
            </div>
          )}
          {infoNote && (
            <div className="mb-4 px-3.5 py-2.5 text-sm text-[#1E3A8A] bg-[#EFF6FF] border border-[#BFDBFE] rounded-lg">
              {infoNote}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'register' && (
              <>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="fp-name">
                    Full Name
                  </label>
                  <input
                    id="fp-name"
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Alex Morgan"
                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="fp-org">
                    Organization Name
                  </label>
                  <input
                    id="fp-org"
                    type="text"
                    value={organizationName}
                    onChange={(e) => setOrganizationName(e.target.value)}
                    placeholder="Northstar Operations"
                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                  />
                </div>
              </>
            )}

            {(mode === 'login' || mode === 'register' || mode === 'forgot') && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="fp-email">
                  Work Email
                </label>
                <input
                  id="fp-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@company.com"
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                />
              </div>
            )}

            {(mode === 'login' || mode === 'register') && (
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="block text-xs font-medium text-slate-700" htmlFor="fp-password">
                    Password
                  </label>
                  {mode === 'login' && (
                    <button
                      type="button"
                      onClick={() => { setMode('forgot'); setError(null); setInfoNote(null); }}
                      className="text-xs font-medium text-[#1D4ED8] hover:underline"
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <input
                  id="fp-password"
                  type="password"
                  required
                  minLength={mode === 'register' ? 8 : 1}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={mode === 'register' ? 'Minimum 8 characters' : 'Enter password'}
                  className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                />
              </div>
            )}

            {mode === 'reset' && (
              <>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="fp-token">
                    Recovery Token
                  </label>
                  <input
                    id="fp-token"
                    type="text"
                    required
                    value={resetToken}
                    onChange={(e) => setResetToken(e.target.value)}
                    className="w-full px-3.5 py-2.5 text-sm font-mono bg-white border border-slate-300 rounded-lg text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1.5" htmlFor="fp-new-pw">
                    New Password
                  </label>
                  <input
                    id="fp-new-pw"
                    type="password"
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Minimum 8 characters"
                    className="w-full px-3.5 py-2.5 text-sm bg-white border border-slate-300 rounded-lg text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
                  />
                </div>
              </>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-[#0F172A] hover:bg-[#1E293B] disabled:opacity-60 text-white text-sm font-medium rounded-lg transition-colors cursor-pointer"
            >
              {busy ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <>
                  <span>
                    {mode === 'login' && 'Sign In'}
                    {mode === 'register' && 'Create Workspace'}
                    {mode === 'forgot' && 'Send Recovery Token'}
                    {mode === 'reset' && 'Update Password'}
                  </span>
                  <ArrowRight className="w-4 h-4" />
                </>
              )}
            </button>
          </form>

          {(mode === 'forgot' || mode === 'reset') && (
            <button
              type="button"
              onClick={() => { setMode('login'); setError(null); setInfoNote(null); }}
              className="mt-4 w-full text-center text-xs font-medium text-slate-600 hover:text-[#0F172A]"
            >
              Back to Sign In
            </button>
          )}

          <div className="mt-7 pt-6 border-t border-slate-200">
            <button
              type="button"
              disabled={demoBusy}
              onClick={handleDemoLaunch}
              className="w-full flex items-center justify-center gap-2 py-2.5 px-4 bg-white border border-slate-300 hover:border-[#1D4ED8] hover:text-[#1D4ED8] text-[#0F172A] text-sm font-medium rounded-lg transition-colors cursor-pointer"
            >
              {demoBusy ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
              <span>Launch Isolated Sandbox Workspace</span>
            </button>
            <p className="mt-2.5 text-xs text-slate-500 text-center">
              Provisions a private organization with sample workflows and historical runs.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
