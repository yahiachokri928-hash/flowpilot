import { useState, type FormEvent } from 'react';
import { CheckCircle2, Plus, Trash2, X } from 'lucide-react';
import type { IntegrationProvider, PublicIntegration, UserRole } from '../../shared/types.ts';
import { apiFetch, ApiError } from '../lib/api.ts';
import { formatRelativeTime } from '../lib/format.ts';

const PROVIDER_FIELDS: Record<IntegrationProvider, Array<{ key: string; label: string; placeholder: string; secret?: boolean }>> = {
  slack: [
    { key: 'channel', label: 'Default Channel', placeholder: '#ops-alerts' },
    { key: 'webhookUrl', label: 'Incoming Webhook URL', placeholder: 'https://hooks.slack.com/services/...', secret: true },
  ],
  smtp: [
    { key: 'host', label: 'SMTP Host', placeholder: 'smtp.postmarkapp.com' },
    { key: 'from', label: 'Sender Address', placeholder: 'alerts@company.com' },
    { key: 'apiToken', label: 'SMTP Password / Token', placeholder: 'Enter credential', secret: true },
  ],
  http_api: [
    { key: 'baseUrl', label: 'Base URL', placeholder: 'https://api.example.com/v1' },
    { key: 'bearerToken', label: 'Bearer Token', placeholder: 'Enter token', secret: true },
  ],
  database: [
    { key: 'namespace', label: 'Collection Namespace', placeholder: 'production' },
  ],
  webhook_signing: [
    { key: 'header', label: 'Signature Header', placeholder: 'x-flowpilot-signature' },
    { key: 'signingSecret', label: 'HMAC Signing Secret', placeholder: 'Enter secret', secret: true },
  ],
  custom: [
    { key: 'baseUrl', label: 'Endpoint URL', placeholder: 'https://service.example.com' },
    { key: 'apiToken', label: 'Secret Token', placeholder: 'Enter secret', secret: true },
  ],
};

export function IntegrationsView({
  integrations,
  userRole,
  onChanged,
  onNotify,
}: {
  integrations: PublicIntegration[];
  userRole: UserRole;
  onChanged: () => void;
  onNotify: (kind: 'success' | 'error' | 'info', text: string) => void;
}) {
  const canEdit = userRole === 'admin' || userRole === 'editor';
  const isAdmin = userRole === 'admin';

  const [editing, setEditing] = useState<PublicIntegration | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [provider, setProvider] = useState<IntegrationProvider>('slack');
  const [description, setDescription] = useState('');
  const [creds, setCreds] = useState<Record<string, string>>({});
  const [testingId, setTestingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const openCreate = () => {
    setEditing(null);
    setCreating(true);
    setName('');
    setProvider('http_api');
    setDescription('');
    setCreds({});
  };

  const openConfigure = (intg: PublicIntegration) => {
    setCreating(false);
    setEditing(intg);
    setName(intg.name);
    setProvider(intg.provider);
    setDescription(intg.description);
    setCreds({});
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      if (editing) {
        await apiFetch(`/api/integrations/${editing.id}`, {
          method: 'PUT',
          json: { name, description, credentials: creds },
        });
        onNotify('success', `Updated encrypted credentials for "${name}".`);
      } else {
        await apiFetch('/api/integrations', {
          method: 'POST',
          json: { name, provider, description, credentials: creds },
        });
        onNotify('success', `Added integration "${name}".`);
      }
      setEditing(null);
      setCreating(false);
      onChanged();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Unable to save integration.');
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async (intg: PublicIntegration) => {
    setTestingId(intg.id);
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>(`/api/integrations/${intg.id}/test`, {
        method: 'POST',
      });
      onNotify('success', res.message);
      onChanged();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Connection test failed.');
      onChanged();
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async (intg: PublicIntegration) => {
    try {
      await apiFetch(`/api/integrations/${intg.id}`, { method: 'DELETE' });
      onNotify('success', `Removed "${intg.name}".`);
      onChanged();
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Unable to remove integration.');
    }
  };

  const activeFields = PROVIDER_FIELDS[provider] || PROVIDER_FIELDS.custom;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">Integrations</h1>
          <p className="text-sm text-slate-500 mt-1">
            Connect external webhooks, SMTP relays, and REST APIs. Credentials are encrypted with AES-256-GCM at rest.
          </p>
        </div>
        {canEdit && (
          <button
            type="button"
            onClick={openCreate}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#0F172A] rounded-lg hover:bg-[#1E293B] cursor-pointer self-start"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Integration</span>
          </button>
        )}
      </div>

      <div className="grid md:grid-cols-2 gap-4">
        {integrations.map((intg) => (
          <div
            key={intg.id}
            className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between gap-4"
          >
            <div>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-[#0F172A]">{intg.name}</h2>
                  <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">{intg.description}</p>
                </div>
                <span
                  className={`text-xs font-medium shrink-0 ${
                    intg.status === 'connected'
                      ? 'text-[#15803D]'
                      : intg.status === 'error'
                      ? 'text-[#B91C1C]'
                      : 'text-[#B45309]'
                  }`}
                >
                  {intg.status === 'connected' ? 'Connected' : intg.status === 'error' ? 'Error' : 'Unconfigured'}
                </span>
              </div>

              {Object.keys(intg.configSummary).length > 0 && (
                <dl className="mt-4 pt-3 border-t border-slate-100 grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
                  {Object.entries(intg.configSummary).map(([k, v]) => (
                    <div key={k} className="min-w-0">
                      <dt className="text-[11px] text-slate-400">{k}</dt>
                      <dd className="font-mono text-[11px] text-slate-700 truncate">{v}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 pt-3 border-t border-slate-100">
              <span className="text-[11px] text-slate-400 tabular-nums">
                {intg.lastTestedAt ? `Tested ${formatRelativeTime(intg.lastTestedAt)}` : 'Not tested yet'}
              </span>
              <div className="flex items-center gap-1.5">
                {canEdit && (
                  <>
                    <button
                      type="button"
                      disabled={testingId === intg.id}
                      onClick={() => void handleTest(intg)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>{testingId === intg.id ? 'Testing…' : 'Test'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openConfigure(intg)}
                      className="px-2.5 py-1.5 text-xs font-medium text-[#0F172A] bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                    >
                      Configure
                    </button>
                  </>
                )}
                {isAdmin && intg.provider !== 'database' && (
                  <button
                    type="button"
                    onClick={() => void handleDelete(intg)}
                    className="p-1.5 text-slate-400 hover:text-[#DC2626] cursor-pointer"
                    aria-label={`Remove ${intg.name}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Create / Configure Modal */}
      {(creating || editing) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/45 p-4">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl w-full max-w-md overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#0F172A]">
                {editing ? `Configure ${editing.name}` : 'Add Integration'}
              </h3>
              <button
                type="button"
                onClick={() => { setEditing(null); setCreating(false); }}
                className="text-slate-400 hover:text-[#0F172A] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSave} className="p-5 space-y-3.5">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Display Name</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Billing REST API"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
              </div>

              {creating && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Provider Type</label>
                  <select
                    value={provider}
                    onChange={(e) => {
                      setProvider(e.target.value as IntegrationProvider);
                      setCreds({});
                    }}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                  >
                    <option value="http_api">External HTTP API</option>
                    <option value="slack">Slack Incoming Webhook</option>
                    <option value="smtp">SMTP Email Relay</option>
                    <option value="webhook_signing">Webhook Signing</option>
                    <option value="custom">Custom Connector</option>
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Description</label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Used for outbound invoice sync"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
              </div>

              <div className="pt-2 border-t border-slate-100 space-y-3">
                <div className="text-[11px] font-medium text-slate-500">
                  Credentials (leave blank to keep existing value)
                </div>
                {activeFields.map((field) => (
                  <div key={field.key}>
                    <label className="block text-xs font-medium text-slate-700 mb-1">{field.label}</label>
                    <input
                      type={field.secret ? 'password' : 'text'}
                      value={creds[field.key] || ''}
                      onChange={(e) => setCreds((prev) => ({ ...prev, [field.key]: e.target.value }))}
                      placeholder={field.placeholder}
                      className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md"
                    />
                  </div>
                ))}
              </div>

              <div className="pt-3 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => { setEditing(null); setCreating(false); }}
                  className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md cursor-pointer disabled:opacity-50"
                >
                  {busy ? 'Saving…' : 'Save Connection'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
