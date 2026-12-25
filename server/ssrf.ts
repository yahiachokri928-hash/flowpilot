import dns from 'dns/promises';
import net from 'net';

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
  'ip6-localhost',
  'ip6-loopback',
]);

export function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.').map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

export function isPrivateIPv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === '::1' || lower === '::' || lower === '0:0:0:0:0:0:0:1') return true;
  if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:')) return true;
  if (lower.startsWith('ff')) return true; // multicast
  if (lower.startsWith('::ffff:')) {
    const v4 = lower.slice(7);
    if (net.isIPv4(v4)) return isPrivateIPv4(v4);
  }
  return false;
}

export function isBlockedIpAddress(ip: string): boolean {
  const ipType = net.isIP(ip);
  if (ipType === 4) return isPrivateIPv4(ip);
  if (ipType === 6) return isPrivateIPv6(ip);
  return true;
}

export function validateOutboundUrl(rawUrl: string): { ok: true; url: URL } | { ok: false; reason: string } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: 'Invalid URL format' };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, reason: 'Only http and https URLs are allowed' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'Embedded URL credentials are not permitted' };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname || BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    return { ok: false, reason: 'Outbound requests to internal or loopback hostnames are blocked' };
  }

  const ipType = net.isIP(hostname);
  if (ipType !== 0 && isBlockedIpAddress(hostname)) {
    return { ok: false, reason: 'Outbound requests to private, loopback, or reserved IP addresses are blocked' };
  }

  return { ok: true, url: parsed };
}

/**
 * Performs DNS resolution and verifies every resolved A/AAAA address is public
 * to prevent DNS rebinding and SSRF attacks targeting internal or metadata services.
 */
export async function validateOutboundUrlWithDns(
  rawUrl: string,
  lookupFn: (hostname: string) => Promise<Array<{ address: string; family: number }>> = (h) =>
    dns.lookup(h, { all: true, verbatim: true })
): Promise<{ ok: true; url: URL; resolvedAddresses: string[] } | { ok: false; reason: string }> {
  const baseCheck = validateOutboundUrl(rawUrl);
  if (!baseCheck.ok) return baseCheck;

  const hostname = baseCheck.url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIP(hostname) !== 0) {
    return { ok: true, url: baseCheck.url, resolvedAddresses: [hostname] };
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupFn(hostname);
  } catch {
    return { ok: false, reason: `DNS resolution failed for hostname "${hostname}"` };
  }

  if (!records || records.length === 0) {
    return { ok: false, reason: `Hostname "${hostname}" did not resolve to any IP address` };
  }

  for (const rec of records) {
    if (isBlockedIpAddress(rec.address)) {
      return {
        ok: false,
        reason: `DNS rebinding blocked: "${hostname}" resolved to restricted address ${rec.address}`,
      };
    }
  }

  return {
    ok: true,
    url: baseCheck.url,
    resolvedAddresses: records.map((r) => r.address),
  };
}
