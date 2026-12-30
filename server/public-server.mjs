import { createReadStream, existsSync, realpathSync } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { isIP } from 'node:net'
import { extname, join, resolve } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import { createOpenRecognition, initializeOpenWindow } from './open-recognition.mjs'

const origin = 'https://student-affairs.site'
const maxBytes = 100_000
const statusPath = '/api/deepseek/status'
const extractPath = '/api/deepseek/extract'
const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
}

export function loadPublicConfig(env = process.env, cwd = process.cwd()) {
  const start = env.SAM_OPEN_START ?? ''
  const port = Number(env.SAM_PUBLIC_PORT || 8788)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('INVALID_PORT')
  const key = env.DEEPSEEK_API_KEY?.trim() ?? ''
  return {
    host: '127.0.0.1', port, origin,
    staticDir: resolve(cwd, env.SAM_STATIC_DIR || 'dist'),
    stateDir: resolve(cwd, env.SAM_OPEN_STATE_DIR || '/var/lib/student-affairs-open'),
    startMs: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/u.test(start) ? Date.parse(start) : NaN,
    apiKey: /^[\x21-\x7e]{20,512}$/u.test(key) ? key : '',
  }
}

// Only the local Nginx instance sets these two headers. It must overwrite rather
// than append client values. Never derive identity from X-Forwarded-For or CF-*.
function clientIp(request) {
  const value = request.headers['x-real-ip']
  if (typeof value !== 'string' || value.includes('%')) return null
  if (isIP(value) === 4) return value
  if (isIP(value) !== 6) return null
  const canonical = new URL('http://[' + value + ']').hostname.slice(1, -1)
  const mapped = /^::ffff:([a-f0-9]+):([a-f0-9]+)$/u.exec(canonical)
  if (!mapped) return canonical
  const [high, low] = mapped.slice(1).map(pair => Number.parseInt(pair, 16))
  return [high >> 8, high & 255, low >> 8, low & 255].join('.')
}

function respond(response, status, code, message) {
  response.writeHead(status, { 'content-type': types['.json'] })
  response.end(JSON.stringify({ configured: false, code, error: code, message }))
}

function readBounded(request) {
  return new Promise((resolveBody, reject) => {
    let count = 0
    const chunks = []
    function fail() { reject(new Error('READ_FAILED')) }
    function onData(chunk) {
      count += chunk.length
      if (count > maxBytes) {
        request.off('data', onData)
        request.resume()
        resolveBody(null)
      } else chunks.push(chunk)
    }
    request.once('aborted', fail)
    request.once('error', fail)
    request.on('data', onData)
    request.once('end', () => resolveBody(Buffer.concat(chunks).toString('utf8')))
  })
}

async function serveApi(req, res, path, service) {
  const isStatus = path === statusPath || path === '/api/source/status'
  if (path !== extractPath && !isStatus) return respond(res, 404, 'NOT_CONFIGURED', '公开站仅提供通知整理。')
  if (req.method !== (isStatus ? 'GET' : 'POST')) return respond(res, 405, 'METHOD_NOT_ALLOWED', '请求方式不支持。')
  const site = req.headers['sec-fetch-site']
  if ((site && site !== 'same-origin' && !(isStatus && site === 'none')) ||
      ((!isStatus || req.headers.origin !== undefined) && req.headers.origin !== origin)) {
    return respond(res, 403, 'ORIGIN_NOT_ALLOWED', '请从本站页面发起请求。')
  }
  if (path === '/api/source/status') return respond(res, 200, 'NOT_CONFIGURED', '网页读取未开放，请粘贴正文。')
  const ip = clientIp(req)
  if (!ip) return respond(res, 503, 'OPEN_STATE_UNAVAILABLE', '无法核对访问来源，仍可使用本机整理。')
  let result
  if (isStatus) {
    result = service.status(ip, req.headers.cookie)
  } else {
    if (!/^application\/json(?:\s*;|$)/iu.test(req.headers['content-type'] ?? '') || req.headers['content-encoding']) {
      return respond(res, 415, 'INVALID_CONTENT_TYPE', '仅支持 JSON 文字。')
    }
    const body = Number(req.headers['content-length'] ?? 0) > maxBytes ? null : await readBounded(req)
    if (body === null) {
      res.setHeader('connection', 'close')
      req.resume()
      return respond(res, 413, 'INPUT_TOO_LARGE', '本次文字过长，请分段整理。')
    }
    result = await service.extract(ip, req.headers.cookie, body)
  }
  const bytes = Buffer.from(await result.arrayBuffer())
  for (const header of ['set-cookie', 'x-request-id']) {
    const value = result.headers.get(header)
    if (value) res.setHeader(header, value)
  }
  res.writeHead(result.status, { 'content-type': types['.json'] })
  res.end(bytes)
}

async function serveWeb(req, res, dir, path) {
  if (req.method !== 'HEAD' && req.method !== 'GET') return respond(res, 405, 'METHOD_NOT_ALLOWED', '请求方式不支持。')
  const asset = /^\/assets\/[a-zA-Z0-9][a-zA-Z0-9._-]*$/u.test(path) && Object.hasOwn(types, extname(path))
  const metadata = path === '/deployment.json'
  const html = path === '/index.html' || /^\/(?:[a-zA-Z0-9-]+\/)*[a-zA-Z0-9-]*$/u.test(path)
  if (!asset && !metadata && !html) return respond(res, 404, 'NOT_FOUND', '页面不存在。')
  const file = join(dir, asset || metadata ? path.slice(1) : 'index.html')
  try {
    if (asset && !(await lstat(join(dir, 'assets'))).isDirectory()) throw new Error('BAD_ASSET_DIR')
    const info = await lstat(file)
    if (!info.isFile()) throw new Error('BAD_FILE')
    res.writeHead(200, {
      'content-type': types[extname(file)], 'content-length': info.size,
      'cache-control': asset ? 'public, max-age=31536000, immutable' : 'no-store',
    })
    if (req.method === 'HEAD') res.end()
    else await pipeline(createReadStream(file), res)
  } catch {
    if (!res.headersSent) respond(res, html ? 503 : 404, 'NOT_FOUND', '页面暂不可用。')
    else res.destroy()
  }
}

export function createPublicServer(config, options = {}) {
  const service = createOpenRecognition(config, options)
  return createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (req, res) => {
    res.setHeader('cache-control', 'no-store')
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('x-frame-options', 'DENY')
    res.setHeader('referrer-policy', 'strict-origin-when-cross-origin')
    res.setHeader('cross-origin-resource-policy', 'same-origin')
    res.setHeader('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()')
    try {
      if (req.socket.remoteAddress !== '127.0.0.1' || req.headers.host !== 'student-affairs.site') {
        return respond(res, 421, 'INVALID_HOST', '请使用正式域名。')
      }
      if (req.headers['x-forwarded-proto'] !== 'https') return respond(res, 403, 'HTTPS_REQUIRED', '请使用 HTTPS。')
      const path = (req.url ?? '').split('?', 1)[0]
      if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\') || path.includes('%') || path.includes('..')) {
        return respond(res, 400, 'INVALID_PATH', '请求地址无效。')
      }
      if (path === '/api' || path.startsWith('/api/')) return await serveApi(req, res, path, service)
      if (path === '/__pilot' || path.startsWith('/__pilot/')) return respond(res, 410, 'PILOT_CLOSED', '旧试用已结束。')
      await serveWeb(req, res, config.staticDir, path)
    } catch {
      if (!res.headersSent) respond(res, 503, 'SERVICE_UNAVAILABLE', '服务暂不可用，仍可使用本机整理。')
      else res.destroy()
    }
  })
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const config = loadPublicConfig()
  if (process.argv[2] === 'init') {
    initializeOpenWindow(config)
    console.log('Initialized a new 30-day open service window.')
  } else if (process.argv.length === 2) {
    createPublicServer(config).listen(config.port, config.host, () => {
      console.log('Student Affairs public server listening on loopback port ' + config.port)
    })
  } else throw new Error('Usage: node server/public-server.mjs [init]')
}
