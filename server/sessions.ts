import crypto from 'crypto';
import type { RefreshSessionRecord, UserRecord } from '../shared/types.ts';
import { generateRefreshToken, hashToken, randomId } from './crypto.ts';
import { db } from './storage.ts';

export const REFRESH_COOKIE_NAME = 'fp_refresh';
export const REFRESH_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function issueRefreshSession(user: UserRecord): { rawToken: string; record: RefreshSessionRecord } {
  const { rawToken, tokenHash } = generateRefreshToken();
  const now = Date.now();
  const record: RefreshSessionRecord = {
    id: randomId('rfs'),
    userId: user.id,
    orgId: user.orgId,
    tokenHash,
    expiresAt: new Date(now + REFRESH_TTL_MS).toISOString(),
    createdAt: new Date(now).toISOString(),
  };
  db.state.refreshSessions.push(record);
  // Keep bounded refresh session records per user
  const userSessions = db.state.refreshSessions.filter((s) => s.userId === user.id);
  if (userSessions.length > 20) {
    const expiredOrOld = userSessions
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(0, userSessions.length - 20)
      .map((s) => s.id);
    const dropSet = new Set(expiredOrOld);
    db.state.refreshSessions = db.state.refreshSessions.filter((s) => !dropSet.has(s.id));
  }
  db.save();
  return { rawToken, record };
}

export type RotateResult =
  | { ok: true; user: UserRecord; rawToken: string; record: RefreshSessionRecord }
  | { ok: false; reason: 'invalid' | 'expired' | 'reused' | 'user_missing' };

/**
 * Rotates an opaque refresh token.
 * Detects replay/reuse of a previously revoked token and immediately revokes all sessions for that user.
 */
export function rotateRefreshSession(rawToken: string): RotateResult {
  if (!rawToken || !rawToken.startsWith('fpr_')) {
    return { ok: false, reason: 'invalid' };
  }

  const tokenHash = hashToken(rawToken);
  const existing = db.state.refreshSessions.find((s) => safeEqualHex(s.tokenHash, tokenHash));
  if (!existing) {
    return { ok: false, reason: 'invalid' };
  }

  if (existing.revokedAt) {
    // Reuse detected — revoke all active sessions for this user to contain compromise
    revokeAllUserRefreshSessions(existing.userId);
    return { ok: false, reason: 'reused' };
  }

  if (new Date(existing.expiresAt).getTime() <= Date.now()) {
    existing.revokedAt = new Date().toISOString();
    db.save();
    return { ok: false, reason: 'expired' };
  }

  const user = db.state.users.find((u) => u.id === existing.userId && u.orgId === existing.orgId);
  if (!user) {
    existing.revokedAt = new Date().toISOString();
    db.save();
    return { ok: false, reason: 'user_missing' };
  }

  // Rotate: revoke old session and mint a fresh one
  existing.revokedAt = new Date().toISOString();
  const next = issueRefreshSession(user);
  return { ok: true, user, rawToken: next.rawToken, record: next.record };
}

export function revokeRefreshSessionByToken(rawToken: string | undefined): boolean {
  if (!rawToken || !rawToken.startsWith('fpr_')) return false;
  const tokenHash = hashToken(rawToken);
  const existing = db.state.refreshSessions.find((s) => safeEqualHex(s.tokenHash, tokenHash));
  if (!existing || existing.revokedAt) return false;
  existing.revokedAt = new Date().toISOString();
  db.save();
  return true;
}

export function revokeAllUserRefreshSessions(userId: string): number {
  const nowIso = new Date().toISOString();
  let count = 0;
  for (const s of db.state.refreshSessions) {
    if (s.userId === userId && !s.revokedAt) {
      s.revokedAt = nowIso;
      count += 1;
    }
  }
  if (count > 0) db.save();
  return count;
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}
