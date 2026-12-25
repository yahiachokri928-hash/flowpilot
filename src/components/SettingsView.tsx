import { useEffect, useState, type FormEvent } from 'react';
import { Copy, Key, Plus, Send, Trash2 } from 'lucide-react';
import type {
  Organization,
  PublicApiKey,
  PublicUser,
  UserRole,
  Workflow,
} from '../../shared/types.ts';
import { apiFetch, ApiError } from '../lib/api.ts';
import { formatRelativeTime } from '../lib/format.ts';

export function SettingsView({
  user,
  organization,
  workflows,
  onUserUpdated,
  onOrgUpdated,
  onNotify,
}: {
  user: PublicUser;
  organization: Organization;
  workflows: Workflow[];
  onUserUpdated: (u: PublicUser) => void;
  onOrgUpdated: (o: Organization) => void;
  onNotify: (kind: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [tab, setTab] = useState<'profile' | 'team' | 'keys' | 'webhooks'>('profile');
  const isAdmin = user.role === 'admin';
  const canEdit = user.role === 'admin' || user.role === 'editor';

  // Profile state
  const [fullName, setFullName] = useState(user.name);
  const [jobTitle, setJobTitle] = useState(user.jobTitle || '');
  const [emailOnFailure, setEmailOnFailure] = useState(user.preferences.emailOnFailure);
  const [timezone, setTimezone] = useState(user.preferences.timezone);
  const [orgName, setOrgName] = useState(organization.name);

  // Team state
  const [members, setMembers] = useState<PublicUser[]>([]);
  const [inviteName, setInviteName] = useState('');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<UserRole>('editor');
  const [invitePassword, setInvitePassword] = useState('');

  // API keys state
  const [apiKeys, setApiKeys] = useState<PublicApiKey[]>([]);
  const [newKeyName, setNewKeyName] = useState('');
  const [newKeyRole, setNewKeyRole] = useState<UserRole>('editor');
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);

  const [testingHookId, setTestingHookId] = useState<string | null>(null);

  const loadMembers = async () => {
    try {
      const res = await apiFetch<{ members: PublicUser[] }>('/api/org/members');
      setMembers(res.members);
    } catch {
      // handled silently
    }
  };

  const loadApiKeys = async () => {
    try {
      const res = await apiFetch<{ apiKeys: PublicApiKey[] }>('/api/api-keys');
      setApiKeys(res.apiKeys);
    } catch {
      // handled silently
    }
  };

  useEffect(() => {
    if (tab === 'team') void loadMembers();
    if (tab === 'keys') void loadApiKeys();
  }, [tab]);

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch<{ user: PublicUser }>('/api/auth/me', {
        method: 'PATCH',
        json: { name: fullName, jobTitle, preferences: { emailOnFailure, timezone } },
      });
      onUserUpdated(res.user);
      if (isAdmin && orgName.trim() !== organization.name) {
        const orgRes = await apiFetch<{ organization: Organization }>('/api/org', {
          method: 'PATCH',
          json: { name: orgName.trim() },
        });
        onOrgUpdated(orgRes.organization);
      }
      onNotify('success', 'Profile and workspace settings saved.');
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Unable to save settings.');
    }
  };

  const handleAddMember = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiFetch<{ member: PublicUser }>('/api/org/members', {
        method: 'POST',
        json: {
          name: inviteName,
          email: inviteEmail,
          role: inviteRole,
          tempPassword: invitePassword,
        },
      });
      setMembers((prev) => [...prev, res.member]);
      setInviteName('');
      setInviteEmail('');
      setInvitePassword('');
      onNotify('success', `Added ${res.member.name} as ${res.member.role}.`);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Unable to add team member.');
    }
  };

  const handleUpdateRole = async (memberId: string, role: UserRole) => {
    try {
      const res = await apiFetch<{ member: PublicUser }>(`/api/org/members/${memberId}`, {
        method: 'PATCH',
        json: { role },
      });
      setMembers((prev) => prev.map((m) => (m.id === memberId ? res.member : m)));
      onNotify('success', `Updated role to ${role}.`);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Unable to update role.');
    }
  };

  const handleRemoveMember = async (memberId: string) => {
    try {
      await apiFetch(`/api/org/members/${memberId}`, { method: 'DELETE' });
      setMembers((prev) => prev.filter((m) => m.id !== memberId));
      onNotify('success', 'Member removed from workspace.');
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Unable to remove member.');
    }
  };

  const handleCreateKey = async (e: FormEvent) => {
    e.preventDefault();
    if (!newKeyName.trim()) return;
    try {
      const res = await apiFetch<{ apiKey: PublicApiKey; secret: string }>('/api/api-keys', {
        method: 'POST',
        json: { name: newKeyName.trim(), role: newKeyRole },
      });
      setApiKeys((prev) => [res.apiKey, ...prev]);
      setRevealedSecret(res.secret);
      setNewKeyName('');
      onNotify('success', 'API key created. Copy it now — it will not be shown again.');
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Unable to create API key.');
    }
  };

  const handleRevokeKey = async (id: string) => {
    try {
      await apiFetch(`/api/api-keys/${id}`, { method: 'DELETE' });
      setApiKeys((prev) => prev.map((k) => (k.id === id ? { ...k, revokedAt: new Date().toISOString() } : k)));
      onNotify('success', 'API key revoked.');
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Unable to revoke key.');
    }
  };

  const handleSendTestWebhook = async (wf: Workflow) => {
    setTestingHookId(wf.id);
    const url = `/api/webhooks/${wf.orgId}/${wf.id}/${wf.webhookKey}`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderId: `ORD-${Math.floor(1000 + Math.random() * 9000)}`,
          customer: 'Test Webhook Client',
          amount: 840,
          segment: 'enterprise',
          email: 'webhook@example.com',
        }),
      });
      const data = (await res.json()) as { executionId?: string; error?: string };
      if (!res.ok) throw new Error(data.error || 'Webhook call failed');
      onNotify('success', `Webhook accepted (execution ${data.executionId}).`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Webhook test failed.');
    } finally {
      setTestingHookId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">Settings</h1>
        <p className="text-sm text-slate-500 mt-1">
          Manage your profile, organization access control, API keys, and live webhook endpoints.
        </p>
      </div>

      <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
        {(
          [
            { id: 'profile', label: 'Profile & Org' },
            { id: 'team', label: 'Team & Roles' },
            { id: 'keys', label: 'API Keys' },
            { id: 'webhooks', label: 'Webhooks' },
          ] as const
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer whitespace-nowrap ${
              tab === item.id ? 'bg-white text-[#0F172A] shadow-xs' : 'text-slate-600 hover:text-[#0F172A]'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'profile' && (
        <form
          onSubmit={handleSaveProfile}
          className="bg-white border border-slate-200 rounded-lg p-6 max-w-2xl space-y-5"
        >
          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">Full Name</label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">Job Title</label>
              <input
                type="text"
                value={jobTitle}
                onChange={(e) => setJobTitle(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">Email</label>
              <input
                type="email"
                disabled
                value={user.email}
                className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">Timezone</label>
              <select
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="UTC">UTC</option>
                <option value="America/New_York">America/New_York</option>
                <option value="America/Los_Angeles">America/Los_Angeles</option>
                <option value="Europe/London">Europe/London</option>
                <option value="Europe/Paris">Europe/Paris</option>
                <option value="Asia/Tokyo">Asia/Tokyo</option>
              </select>
            </div>
          </div>

          <div className="pt-4 border-t border-slate-100 space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">Organization Name</label>
              <input
                type="text"
                disabled={!isAdmin}
                value={orgName}
                onChange={(e) => setOrgName(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg disabled:bg-slate-50 disabled:text-slate-500"
              />
            </div>
            <label className="flex items-center gap-2.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={emailOnFailure}
                onChange={(e) => setEmailOnFailure(e.target.checked)}
              />
              <span>Notify me when an active workflow run fails</span>
            </label>
          </div>

          <div className="pt-2">
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-lg cursor-pointer"
            >
              Save Changes
            </button>
          </div>
        </form>
      )}

      {tab === 'team' && (
        <div className="space-y-6 max-w-3xl">
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h2 className="text-sm font-semibold text-[#0F172A]">Workspace Members</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Role-based access control enforces permissions on every backend route.
              </p>
            </div>
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50 text-[11px] font-medium text-slate-500">
                  <th className="py-2.5 px-5">Member</th>
                  <th className="py-2.5 px-3">Role</th>
                  <th className="py-2.5 px-5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {members.map((m) => (
                  <tr key={m.id}>
                    <td className="py-3 px-5">
                      <div className="font-medium text-[#0F172A]">{m.name}</div>
                      <div className="text-[11px] text-slate-500">{m.email}</div>
                    </td>
                    <td className="py-3 px-3">
                      {isAdmin && m.id !== user.id ? (
                        <select
                          value={m.role}
                          onChange={(e) => void handleUpdateRole(m.id, e.target.value as UserRole)}
                          className="text-xs border border-slate-300 rounded px-2 py-1 bg-white capitalize"
                        >
                          <option value="admin">Admin</option>
                          <option value="editor">Editor</option>
                          <option value="viewer">Viewer</option>
                        </select>
                      ) : (
                        <span className="capitalize text-slate-700 font-medium">{m.role}</span>
                      )}
                    </td>
                    <td className="py-3 px-5 text-right">
                      {isAdmin && m.id !== user.id && (
                        <button
                          type="button"
                          onClick={() => void handleRemoveMember(m.id)}
                          className="p-1 text-slate-400 hover:text-[#DC2626] cursor-pointer"
                          aria-label={`Remove ${m.name}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {isAdmin && (
            <form
              onSubmit={handleAddMember}
              className="bg-white border border-slate-200 rounded-lg p-5 space-y-4"
            >
              <h3 className="text-sm font-semibold text-[#0F172A]">Add Member</h3>
              <div className="grid sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  required
                  value={inviteName}
                  onChange={(e) => setInviteName(e.target.value)}
                  placeholder="Full name"
                  className="px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
                <input
                  type="email"
                  required
                  value={inviteEmail}
                  onChange={(e) => setInviteEmail(e.target.value)}
                  placeholder="member@company.com"
                  className="px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
                <select
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as UserRole)}
                  className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                >
                  <option value="editor">Editor (create &amp; execute)</option>
                  <option value="viewer">Viewer (read-only)</option>
                  <option value="admin">Admin (full control)</option>
                </select>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={invitePassword}
                  onChange={(e) => setInvitePassword(e.target.value)}
                  placeholder="Initial password (min 8 chars)"
                  className="px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
              </div>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Team Member</span>
              </button>
            </form>
          )}
        </div>
      )}

      {tab === 'keys' && (
        <div className="space-y-5 max-w-3xl">
          {canEdit && (
            <form
              onSubmit={handleCreateKey}
              className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col sm:flex-row sm:items-end gap-3"
            >
              <div className="flex-1">
                <label className="block text-xs font-medium text-slate-700 mb-1">API Key Name</label>
                <input
                  type="text"
                  required
                  value={newKeyName}
                  onChange={(e) => setNewKeyName(e.target.value)}
                  placeholder="CI/CD Trigger Key"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
                />
              </div>
              {isAdmin && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Scope Role</label>
                  <select
                    value={newKeyRole}
                    onChange={(e) => setNewKeyRole(e.target.value as UserRole)}
                    className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
                  >
                    <option value="editor">Editor</option>
                    <option value="viewer">Viewer</option>
                    <option value="admin">Admin</option>
                  </select>
                </div>
              )}
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0F172A] hover:bg-[#1E293B] rounded-md cursor-pointer whitespace-nowrap"
              >
                <Key className="w-3.5 h-3.5" />
                <span>Create Key</span>
              </button>
            </form>
          )}

          {revealedSecret && (
            <div className="bg-[#EFF6FF] border border-[#BFDBFE] rounded-lg p-4 space-y-2">
              <div className="text-xs font-semibold text-[#1E3A8A]">
                Copy your new API key now — it is stored hashed and will not be displayed again.
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 px-3 py-2 bg-white border border-[#BFDBFE] rounded text-xs font-mono break-all">
                  {revealedSecret}
                </code>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(revealedSecret);
                    onNotify('success', 'API key copied to clipboard.');
                  }}
                  className="px-3 py-2 text-xs font-medium bg-[#1D4ED8] text-white rounded hover:bg-[#1E40AF] cursor-pointer"
                >
                  Copy
                </button>
              </div>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {apiKeys.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-500">
                No workspace API keys created yet.
              </div>
            ) : (
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50 text-[11px] font-medium text-slate-500">
                    <th className="py-2.5 px-5">Name</th>
                    <th className="py-2.5 px-3">Prefix</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3">Created</th>
                    <th className="py-2.5 px-5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {apiKeys.map((k) => (
                    <tr key={k.id}>
                      <td className="py-3 px-5 font-medium text-[#0F172A]">{k.name}</td>
                      <td className="py-3 px-3 font-mono text-slate-600">{k.prefix}</td>
                      <td className={`py-3 px-3 font-medium ${k.revokedAt ? 'text-slate-400' : 'text-[#15803D]'}`}>
                        {k.revokedAt ? 'Revoked' : 'Active'}
                      </td>
                      <td className="py-3 px-3 text-slate-500 tabular-nums">
                        {formatRelativeTime(k.createdAt)}
                      </td>
                      <td className="py-3 px-5 text-right">
                        {canEdit && !k.revokedAt && (
                          <button
                            type="button"
                            onClick={() => void handleRevokeKey(k.id)}
                            className="text-xs text-[#B91C1C] hover:underline cursor-pointer"
                          >
                            Revoke
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {tab === 'webhooks' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden max-w-4xl">
          <div className="px-5 py-4 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-[#0F172A]">Workflow Webhook Endpoints</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Send an HTTP POST request to any active workflow URL below to enqueue execution immediately.
            </p>
          </div>
          {workflows.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">No workflows found.</div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {workflows.map((wf) => {
                const url = `${window.location.origin}/api/webhooks/${wf.orgId}/${wf.id}/${wf.webhookKey}`;
                return (
                  <li key={wf.id} className="px-5 py-4 space-y-2">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-[#0F172A]">{wf.name}</span>
                      <span className={wf.status === 'active' ? 'text-[#15803D] font-medium' : 'text-slate-400'}>
                        {wf.status}
                      </span>
                    </div>
                    <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                      <code className="flex-1 px-3 py-1.5 bg-slate-50 border border-slate-200 rounded text-[11px] font-mono text-slate-600 truncate">
                        POST {url}
                      </code>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard.writeText(url);
                            onNotify('success', 'Webhook URL copied.');
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs border border-slate-200 rounded hover:bg-slate-50 cursor-pointer"
                        >
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy</span>
                        </button>
                        <button
                          type="button"
                          disabled={testingHookId === wf.id || wf.status !== 'active'}
                          onClick={() => void handleSendTestWebhook(wf)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-40 rounded cursor-pointer"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>{testingHookId === wf.id ? 'Sending…' : 'Send Test'}</span>
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
