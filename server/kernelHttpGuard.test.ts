import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { describe, it } from 'node:test'
import {
  isAllowedKernelOrigin,
  isJsonContentType,
  isLoopbackHostHeader,
  KERNEL_TOKEN_HEADER,
  validateKernelRequest,
} from './kernelHttpGuard.ts'
import { createKernelSession } from './rKernelHost.ts'

async function sendRaw(
  session: ReturnType<typeof createKernelSession>,
  opts: {
    method: 'GET' | 'POST'
    path: string
    headers?: Record<string, string>
    body?: string
  },
): Promise<{ status: number; json: Record<string, unknown> }> {
  return await new Promise((resolve, reject) => {
    const server = createServer((req, res) => {
      void session.handleApi(req, res).then((handled) => {
        if (!handled) {
          res.statusCode = 404
          res.end('not found')
        }
      })
    })
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (!addr || typeof addr === 'string') {
        reject(new Error('no address'))
        return
      }
      const body = opts.body ?? ''
      import('node:http').then(({ request }) => {
        const client = request(
          {
            hostname: '127.0.0.1',
            port: addr.port,
            path: opts.path,
            method: opts.method,
            headers: {
              ...(body ? { 'Content-Length': String(Buffer.byteLength(body)) } : {}),
              ...(opts.headers ?? {}),
            },
          },
          (res) => {
            const chunks: Buffer[] = []
            res.on('data', (chunk) => chunks.push(chunk as Buffer))
            res.on('end', () => {
              server.close()
              const text = Buffer.concat(chunks).toString('utf8')
              let json: Record<string, unknown> = {}
              try {
                json = text ? (JSON.parse(text) as Record<string, unknown>) : {}
              } catch {
                json = { raw: text }
              }
              resolve({ status: res.statusCode ?? 0, json })
            })
          },
        )
        client.on('error', (err) => {
          server.close()
          reject(err)
        })
        if (body) client.write(body)
        client.end()
      }, reject)
    })
  })
}

describe('kernelHttpGuard', () => {
  it('accepts loopback hosts and rejects DNS-rebinding hosts', () => {
    assert.equal(isLoopbackHostHeader('127.0.0.1:5173'), true)
    assert.equal(isLoopbackHostHeader('localhost:5173'), true)
    assert.equal(isLoopbackHostHeader('localhost'), true)
    assert.equal(isLoopbackHostHeader('[::1]:5173'), true)

    assert.equal(isLoopbackHostHeader('evil.com'), false)
    assert.equal(isLoopbackHostHeader('127.0.0.1.evil.com:5173'), false)
    assert.equal(isLoopbackHostHeader('localhost.attacker.org'), false)
    assert.equal(isLoopbackHostHeader(''), false)
    assert.equal(isLoopbackHostHeader(undefined), false)
  })

  it('allows absent or loopback Origin and rejects external/null origins', () => {
    assert.equal(isAllowedKernelOrigin(undefined), true)
    assert.equal(isAllowedKernelOrigin('http://127.0.0.1:5173'), true)
    assert.equal(isAllowedKernelOrigin('http://localhost:41234'), true)
    assert.equal(isAllowedKernelOrigin('http://[::1]:5173'), true)

    assert.equal(isAllowedKernelOrigin('https://evil.com'), false)
    assert.equal(isAllowedKernelOrigin('null'), false)
    assert.equal(isAllowedKernelOrigin('file:///tmp/x.html'), false)
  })

  it('requires application/json Content-Type on POSTs (blocks CORS simple requests)', () => {
    assert.equal(isJsonContentType('application/json'), true)
    assert.equal(isJsonContentType('application/json; charset=utf-8'), true)
    assert.equal(isJsonContentType('text/plain'), false)
    assert.equal(isJsonContentType('application/x-www-form-urlencoded'), false)
    assert.equal(isJsonContentType(undefined), false)
  })

  it('enforces Host, Origin, Content-Type, and X-Cello-Token in validateKernelRequest', () => {
    const token = 'secret-session-token-123'

    assert.deepEqual(
      validateKernelRequest(
        {
          method: 'POST',
          headers: {
            host: '127.0.0.1:5173',
            origin: 'http://127.0.0.1:5173',
            'content-type': 'application/json',
            [KERNEL_TOKEN_HEADER]: token,
          },
        },
        token,
      ),
      { ok: true },
    )

    // CORS simple POST with text/plain is rejected with 415.
    const simpleCsrf = validateKernelRequest(
      {
        method: 'POST',
        headers: {
          host: '127.0.0.1:5173',
          'content-type': 'text/plain',
          [KERNEL_TOKEN_HEADER]: token,
        },
      },
      token,
    )
    assert.equal(simpleCsrf.ok, false)
    if (!simpleCsrf.ok) assert.equal(simpleCsrf.status, 415)

    // Cross-origin request is rejected with 403.
    const crossOrigin = validateKernelRequest(
      {
        method: 'POST',
        headers: {
          host: '127.0.0.1:5173',
          origin: 'https://evil.example',
          'content-type': 'application/json',
          [KERNEL_TOKEN_HEADER]: token,
        },
      },
      token,
    )
    assert.equal(crossOrigin.ok, false)
    if (!crossOrigin.ok) assert.equal(crossOrigin.status, 403)

    // Missing or wrong token is rejected with 403.
    const missingToken = validateKernelRequest(
      {
        method: 'GET',
        headers: { host: '127.0.0.1:5173' },
      },
      token,
    )
    assert.equal(missingToken.ok, false)
    if (!missingToken.ok) assert.equal(missingToken.status, 403)
  })

  it('enforces token and Content-Type on live KernelSession HTTP routes', async () => {
    const session = createKernelSession({ authToken: 'live-test-token' })
    try {
      const noToken = await sendRaw(session, {
        method: 'GET',
        path: '/api/kernel/status',
      })
      assert.equal(noToken.status, 403)

      const wrongContentType = await sendRaw(session, {
        method: 'POST',
        path: '/api/kernel/eval',
        headers: {
          'Content-Type': 'text/plain',
          [KERNEL_TOKEN_HEADER]: 'live-test-token',
        },
        body: JSON.stringify({ code: '1 + 1' }),
      })
      assert.equal(wrongContentType.status, 415)

      const crossOrigin = await sendRaw(session, {
        method: 'GET',
        path: '/api/kernel/status',
        headers: {
          Origin: 'https://attacker.example',
          [KERNEL_TOKEN_HEADER]: 'live-test-token',
        },
      })
      assert.equal(crossOrigin.status, 403)

      const badJson = await sendRaw(session, {
        method: 'POST',
        path: '/api/kernel/config',
        headers: {
          'Content-Type': 'application/json',
          [KERNEL_TOKEN_HEADER]: 'live-test-token',
        },
        body: '{not-json',
      })
      assert.equal(badJson.status, 400)
    } finally {
      session.stop()
    }
  })
})
