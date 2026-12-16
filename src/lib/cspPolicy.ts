/**
 * Document CSP for the Electron desktop host (and optional meta tag).
 * - `script-src` keeps `'self'` (no `'unsafe-inline'`, blocking Mermaid click
 *   directives / inline script injection) and allows `'unsafe-eval'` to match
 *   `index.html` so the in-browser JavaScript fallback kernel (`new Function`
 *   in `src/lib/runtime.ts`) works in the desktop shell.
 * - Mermaid SVGs rely on inline `style=""` attributes, so `style-src` allows
 *   `'unsafe-inline'`.
 */
export const CELLO_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-eval'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob:",
  // BYO Agent chat (web path / any renderer fetch). Desktop prefers main-process IPC.
  "connect-src 'self' https://api.openai.com https://api.anthropic.com",
  "worker-src 'self' blob:",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ')

export function cspAllowsInlineStyles(policy = CELLO_CONTENT_SECURITY_POLICY): boolean {
  return /style-src[^;]*'unsafe-inline'/.test(policy)
}

export function cspAllowsJsFallbackEval(policy = CELLO_CONTENT_SECURITY_POLICY): boolean {
  return /script-src[^;]*'unsafe-eval'/.test(policy)
}
