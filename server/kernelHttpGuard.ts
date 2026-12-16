import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage } from 'node:http'

export const KERNEL_TOKEN_HEADER = 'x-cello-token'
/** 16 MiB cap on JSON kernel requests to prevent unbounded memory buffering. */
export const MAX_KERNEL_BODY_BYTES = 16 * 1024 * 1024

export class PayloadTooLargeError extends Error {
  readonly statusCode = 413
  constructor(limitBytes = MAX_KERNEL_BODY_BYTES) {
    super(`Request body exceeds limit (${limitBytes} bytes)`)
    this.name = 'PayloadTooLargeError'
  }
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

/**
 * Strip optional `:port` from an HTTP Host header and verify loopback-only.
 * Blocks DNS rebinding attacks against the local kernel host.
 */
export function isLoopbackHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader || typeof hostHeader !== 'string') return false
  const trimmed = hostHeader.trim().toLowerCase()
  if (!trimmed) return false
  // Bracketed IPv6: [::1] or [::1]:5173
  if (trimmed.startsWith('[')) {
    const close = trimmed.indexOf(']')
    if (close < 0) return false
    const host = trimmed.slice(0, close + 1)
    const rest = trimmed.slice(close + 1)
    if (rest && !/^:\d+$/.test(rest)) return false
    return LOOPBACK_HOSTS.has(host)
  }
  const colon = trimmed.indexOf(':')
  const host = colon >= 0 ? trimmed.slice(0, colon) : trimmed
  const portPart = colon >= 0 ? trimmed.slice(colon + 1) : ''
  if (portPart && !/^\d+$/.test(portPart)) return false
  return LOOPBACK_HOSTS.has(host)
}

/**
 * Verify Origin header when present: only loopback HTTP(S) origins may call
 * `/api/kernel/*`. Absent Origin is allowed (same-origin GETs, Node clients).
 */
export function isAllowedKernelOrigin(originHeader: string | undefined): boolean {
  if (originHeader === undefined || originHeader === '') return true
  const trimmed = originHeader.trim()
  if (!trimmed || trimmed.toLowerCase() === 'null') return false
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  const hostname = parsed.hostname.toLowerCase()
  return LOOPBACK_HOSTS.has(hostname)
}

/** Require `application/json` on POSTs so CORS simple requests cannot hit eval/config. */
export function isJsonContentType(contentTypeHeader: string | undefined): boolean {
  if (!contentTypeHeader || typeof contentTypeHeader !== 'string') return false
  const mime = contentTypeHeader.split(';')[0]?.trim().toLowerCase() ?? ''
  return mime === 'application/json'
}

export function tokensEqual(expected: string, actual: string | undefined): boolean {
  if (!expected || !actual) return false
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(actual, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

export type KernelGuardResult =
  | { ok: true }
  | { ok: false; status: number; error: string }

/**
 * Guard `/api/kernel/*` against cross-origin CSRF, DNS rebinding, and
 * unauthorized local processes.
 */
/**
 * True when the TCP peer is loopback (IPv4, IPv6, or IPv4-mapped IPv6).
 * Defense in depth if a host is ever bound beyond 127.0.0.1.
 */
export function isLoopbackRemoteAddress(address: string | undefined | null): boolean {
  if (!address || typeof address !== 'string') return false
  const normalized = address.trim().toLowerCase().replace(/^::ffff:/, '')
  return (
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === 'localhost'
  )
}

export function validateKernelRequest(
  req: Pick<IncomingMessage, 'method' | 'headers'>,
  expectedToken: string | null,
): KernelGuardResult {
  const host = Array.isArray(req.headers.host) ? req.headers.host[0] : req.headers.host
  // Missing Host is rejected — DNS-rebinding clients must not omit it.
  if (!isLoopbackHostHeader(host)) {
    return { ok: false, status: 403, error: 'Forbidden host' }
  }

  const origin = Array.isArray(req.headers.origin)
    ? req.headers.origin[0]
    : req.headers.origin
  if (!isAllowedKernelOrigin(origin)) {
    return { ok: false, status: 403, error: 'Forbidden origin' }
  }

  if (req.method === 'POST') {
    const contentType = Array.isArray(req.headers['content-type'])
      ? req.headers['content-type'][0]
      : req.headers['content-type']
    if (!isJsonContentType(contentType)) {
      return {
        ok: false,
        status: 415,
        error: 'Content-Type must be application/json',
      }
    }
  }

  // Production hosts always pass a non-null token. `null` is test-only opt-out.
  if (expectedToken !== null) {
    const rawToken = req.headers[KERNEL_TOKEN_HEADER]
    const provided = Array.isArray(rawToken) ? rawToken[0] : rawToken
    if (!tokensEqual(expectedToken, provided)) {
      return { ok: false, status: 403, error: 'Invalid or missing kernel session token' }
    }
  }

  return { ok: true }
}
