/**
 * Optional password protection. Enabled when ACCESS_PASSWORD is set.
 *
 * Sessions are stateless HMAC-signed cookies. The signing key is derived from
 * SESSION_SECRET (or, if unset, from ACCESS_PASSWORD), so changing either one
 * logs everybody out. Only Web Crypto is used so this also runs in the proxy.
 */

export const SESSION_COOKIE = "scheibierer_session";

const encoder = new TextEncoder();

function accessPassword(): string | null {
  const password = process.env.ACCESS_PASSWORD;
  return password ? password : null;
}

export function isAuthEnabled(): boolean {
  return accessPassword() !== null;
}

export function sessionTtlSeconds(): number {
  const hours = Number.parseInt(process.env.SESSION_TTL_HOURS ?? "", 10);
  return (
    (Number.isFinite(hours) && hours > 0 ? Math.min(hours, 24 * 30) : 12) * 3600
  );
}

let cachedKey: { source: string; key: Promise<CryptoKey> } | null = null;

function signingKey(): Promise<CryptoKey> {
  const source = `scheibierer-session-v1\n${process.env.SESSION_SECRET || accessPassword() || ""}`;
  if (cachedKey?.source !== source) {
    cachedKey = {
      source,
      key: crypto.subtle
        .digest("SHA-256", encoder.encode(source))
        .then((raw) =>
          crypto.subtle.importKey(
            "raw",
            raw,
            { name: "HMAC", hash: "SHA-256" },
            false,
            ["sign", "verify"],
          ),
        ),
    };
  }
  return cachedKey.key;
}

function toBase64Url(bytes: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) return null;
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function createSessionToken(now = Date.now()): Promise<string> {
  const expiresAt = Math.floor(now / 1000) + sessionTtlSeconds();
  const signature = await crypto.subtle.sign(
    "HMAC",
    await signingKey(),
    encoder.encode(`v1.${expiresAt}`),
  );
  return `${expiresAt}.${toBase64Url(signature)}`;
}

export async function verifySessionToken(
  token: string | undefined | null,
  now = Date.now(),
): Promise<boolean> {
  if (!token) return false;
  const match = /^(\d{1,12})\.([A-Za-z0-9_-]+)$/.exec(token);
  if (!match) return false;
  const expiresAt = Number(match[1]);
  if (expiresAt * 1000 <= now) return false;
  const signature = fromBase64Url(match[2]);
  if (!signature) return false;
  // crypto.subtle.verify compares in constant time.
  return crypto.subtle.verify(
    "HMAC",
    await signingKey(),
    signature,
    encoder.encode(`v1.${expiresAt}`),
  );
}

/** Compares a login attempt with ACCESS_PASSWORD without leaking timing. */
export async function checkPassword(candidate: string): Promise<boolean> {
  const expected = accessPassword();
  if (expected === null) return false;
  const key = await signingKey();
  const [a, b] = await Promise.all([
    crypto.subtle.sign("HMAC", key, encoder.encode(`pw\n${candidate}`)),
    crypto.subtle.sign("HMAC", key, encoder.encode(`pw\n${expected}`)),
  ]);
  const left = new Uint8Array(a);
  const right = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

/** Reads one cookie from a Cookie header. */
export function readCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name)
      return part.slice(index + 1).trim();
  }
  return null;
}

export async function isAuthenticatedRequest(
  request: Request,
): Promise<boolean> {
  if (!isAuthEnabled()) return true;
  return verifySessionToken(
    readCookie(request.headers.get("cookie"), SESSION_COOKIE),
  );
}

// --- Login rate limiting (per client address, in memory) -------------------

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 10;
const loginFailures = new Map<string, { count: number; resetAt: number }>();

export function clientAddress(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  return (
    forwarded?.split(",")[0]?.trim() ||
    request.headers.get("x-real-ip") ||
    "unknown"
  ).slice(0, 64);
}

export function isLoginBlocked(address: string, now = Date.now()): boolean {
  const entry = loginFailures.get(address);
  if (!entry) return false;
  if (entry.resetAt <= now) {
    loginFailures.delete(address);
    return false;
  }
  return entry.count >= LOGIN_MAX_FAILURES;
}

export function recordLoginFailure(address: string, now = Date.now()) {
  if (loginFailures.size > 10_000) {
    for (const [key, value] of loginFailures) {
      if (value.resetAt <= now) loginFailures.delete(key);
    }
  }
  const entry = loginFailures.get(address);
  if (!entry || entry.resetAt <= now) {
    loginFailures.set(address, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    entry.count += 1;
  }
}

export function clearLoginFailures(address: string) {
  loginFailures.delete(address);
}
