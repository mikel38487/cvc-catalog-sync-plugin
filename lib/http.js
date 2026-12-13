/**
 * HTTP-слой плагина: один prefix-маршрут `/cvc`, авторизация DSH и JSON.
 *
 * Все три функции регистрируют свои подмаршруты в одной таблице, поэтому
 * выключенная функция отвечает 404 без повторной регистрации prefix-маршрута
 * на веб-сервере (две регистрации одного префикса конфликтуют).
 *
 * @module cvc-catalog-sync-plugin/lib/http
 */

/** Префикс, под которым живёт весь HTTP плагина. */
export const CVC_PREFIX = '/cvc'

/** Верхняя граница тела запроса: конфиг — это несколько килобайт. */
export const BODY_LIMIT = 65536

/**
 * Ошибка HTTP-слоя с кодом ответа.
 */
export class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} message
   */
  constructor(status, message) {
    super(message)
    this.name = 'HttpError'
    this.status = status
  }
}

/**
 * Ответить JSON без кэширования.
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 */
export function sendJson(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(JSON.stringify(body))
}

/**
 * Запрос объявлен как JSON.
 * @param {import('node:http').IncomingMessage} req
 * @returns {boolean}
 */
export function isJsonRequest(req) {
  const header = String(req.headers?.['content-type'] ?? '')
  return header.split(';')[0].trim().toLowerCase() === 'application/json'
}

/**
 * Запрос пришёл с чужого сайта.
 * @param {import('node:http').IncomingMessage} req
 * @returns {boolean}
 */
export function isCrossSite(req) {
  return String(req.headers?.['sec-fetch-site'] ?? '').toLowerCase() === 'cross-site'
}

/** Дополнительный браузерный фильтр, не заменяет авторизацию DSH. */
function rejectCrossSite(req, res) {
  if (!isCrossSite(req)) return false
  sendJson(res, 403, { error: 'forbidden' })
  return true
}

/**
 * Ответить 405 с перечнем допустимых методов.
 * @param {import('node:http').ServerResponse} res
 * @param {readonly string[]} allow
 */
export function methodNotAllowed(res, allow) {
  const methods = allow.join(', ')
  res.setHeader?.('allow', methods)
  sendJson(res, 405, { error: `method not allowed; use ${methods}` })
}

/**
 * Прочитать JSON-тело запроса с ограничением размера.
 * @param {import('node:http').IncomingMessage} req
 * @param {number} [limit]
 * @returns {Promise<unknown>}
 */
export function readJsonBody(req, limit = BODY_LIMIT) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buffer.length
      if (size > limit) {
        reject(new HttpError(413, 'request body is too large'))
        req.destroy?.()
        return
      }
      chunks.push(buffer)
    })
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      if (text.trim().length === 0) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(text))
      } catch (error) {
        reject(new HttpError(400, `invalid JSON: ${error instanceof Error ? error.message : String(error)}`))
      }
    })
    req.on('error', reject)
  })
}

/**
 * Убрать слэши с обоих концов пути.
 * @param {unknown} value
 * @returns {string}
 */
function trimSlashes(value) {
  const text = String(value ?? '')
  let start = 0
  let end = text.length
  while (start < end && text[start] === '/') start += 1
  while (end > start && text[end - 1] === '/') end -= 1
  return text.slice(start, end)
}

/**
 * @typedef {{
 *   requestRejection?: (request: { headers: Headers | Readonly<Record<string, string | readonly string[] | undefined>> }) => 401 | 403 | undefined,
 *   admit?: (request: {
 *     headers: Headers | Readonly<Record<string, string | readonly string[] | undefined>>,
 *     method?: string,
 *     url?: string,
 *   }) => { peer: object } | { rejection: 401 | 403 | 503 },
 * }} ConnectionAuthorizer
 */

/**
 * Создать таблицу маршрутов и обработчик prefix-маршрута.
 *
 * @param {{ prefix?: string, log?: (message: string) => void }} [options]
 * @returns {{
 *   prefix: string,
 *   register: (path: string, handler: (req: any, res: any) => unknown) => () => void,
 *   handle: (req: any, res: any) => Promise<void>,
 *   attach: (webServer: { register: (route: unknown) => () => void }, connection?: ConnectionAuthorizer) => () => void,
 *   paths: () => string[],
 * }}
 */
export function createRouter(options = {}) {
  const prefix = typeof options.prefix === 'string' && options.prefix.trim().length > 0
    ? `/${trimSlashes(options.prefix)}`
    : CVC_PREFIX
  const log = typeof options.log === 'function' ? options.log : () => {}

  /** @type {Map<string, (req: any, res: any) => unknown>} */
  const routes = new Map()

  /** Живая регистрация prefix-маршрута на веб-сервере, если она есть. */
  let attached = null

  /**
   * Зарегистрировать обработчик подмаршрута.
   * @param {string} path — путь без префикса, например `state`.
   * @param {(req: any, res: any) => unknown} handler
   * @returns {() => void} disposer, снимающий только свою регистрацию.
   */
  function register(path, handler) {
    if (typeof handler !== 'function') throw new TypeError('createRouter: handler must be a function')
    const key = trimSlashes(path)
    if (routes.has(key)) throw new Error(`cvc: route "${key}" is already registered`)
    routes.set(key, handler)
    return () => {
      if (routes.get(key) === handler) routes.delete(key)
    }
  }

  /**
   * Диспетчеризация после проверки доступа: путь (404), затем JSON (415),
   * затем обработчик подмаршрута со своей проверкой метода.
   * @param {any} req
   * @param {any} res
   * @returns {Promise<void>}
   */
  async function dispatch(req, res) {
    let pathname
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname
    } catch {
      sendJson(res, 400, { error: 'malformed url' })
      return
    }
    if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) {
      sendJson(res, 404, { error: 'not found' })
      return
    }

    const key = trimSlashes(pathname.slice(prefix.length))
    const handler = routes.get(key)
    if (handler === undefined) {
      sendJson(res, 404, { error: 'not found' })
      return
    }

    // Тело несут только PUT/POST; они обязаны быть JSON. Проверка идёт после
    // поиска маршрута, чтобы не перекрывать 404/405 ответом про content-type.
    const method = String(req.method ?? 'GET').toUpperCase()
    if ((method === 'PUT' || method === 'POST') && !isJsonRequest(req)) {
      sendJson(res, 415, { error: 'content-type: application/json required' })
      return
    }

    try {
      await handler(req, res)
    } catch (error) {
      if (res?.writableEnded === true || res?.headersSent === true) {
        log(`cvc: response already sent, error: ${error instanceof Error ? error.message : String(error)}`)
        return
      }
      const status = error instanceof HttpError ? error.status : 500
      const message = error instanceof Error ? error.message : String(error)
      if (status >= 500) log(`cvc: ${key} failed: ${message}`)
      sendJson(res, status, { error: message })
    }
  }

  /**
   * Повесить prefix-маршрут на веб-сервер DSH. Сервис connection обязателен
   * для HTTP, но не для инструментов. При замене сервисов сначала снимается
   * прежний маршрут, даже если новую авторизацию подключить нельзя.
   * @param {{ register: (route: unknown) => () => void }} webServer
   * @param {ConnectionAuthorizer} [connection]
   * @returns {() => void}
   */
  function attach(webServer, connection) {
    if (webServer === null || typeof webServer !== 'object' || typeof webServer.register !== 'function') {
      throw new Error('cvc: webServer.register is unavailable')
    }
    if (attached !== null) {
      try {
        attached()
      } catch (error) {
        log(`cvc: previous prefix route teardown failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    /** @type {'webServerPeer' | 'requestRejection' | undefined} */
    let admissionMode
    try {
      // В DSH 0.3 admit нужен только как признак нового WebServer-контракта:
      // саму проверку выполняет WebServer и отдаёт готового Peer в handler.
      if (typeof connection?.admit === 'function') admissionMode = 'webServerPeer'
      else if (typeof connection?.requestRejection === 'function') admissionMode = 'requestRejection'
    } catch {
      // Сервис недоступен: не открывать маршрут без его проверки.
    }
    if (admissionMode === undefined) {
      log('cvc: HTTP routes not registered: connection.admit/requestRejection is unavailable')
      return () => {}
    }
    let active = true
    const dispose = webServer.register({
      kind: 'prefix',
      path: prefix,
      ...admissionMode === 'webServerPeer' ? { auth: 'required' } : {},
      async handler(req, res, peer) {
        if (!active) {
          sendJson(res, 404, { error: 'not found' })
          return
        }
        if (rejectCrossSite(req, res)) return
        let rejection
        try {
          if (admissionMode === 'webServerPeer') {
            const validPeer = peer !== null && typeof peer === 'object' && !Array.isArray(peer)
              && typeof peer.id === 'string' && peer.id.length > 0
              && peer.ctx !== null && typeof peer.ctx === 'object' && !Array.isArray(peer.ctx)
              && peer.principal !== null && typeof peer.principal === 'object' && !Array.isArray(peer.principal)
              && typeof peer.principal.kind === 'string' && peer.principal.kind.length > 0
              && peer.signal !== null && typeof peer.signal === 'object' && !Array.isArray(peer.signal)
              && typeof peer.signal.aborted === 'boolean'
              && (peer.interactions === 'answer' || peer.interactions === 'none')
              && typeof peer.dispose === 'function'
            if (!validPeer) rejection = 503
            else rejection = peer.signal.aborted === true ? 401 : undefined
          } else {
            // DSH 0.2.2: прежний контракт авторизации.
            rejection = connection.requestRejection({ headers: req.headers })
          }
        } catch {
          sendJson(res, 503, { error: 'authorization unavailable' })
          return
        }
        if (rejection !== undefined) {
          if (rejection === 401) sendJson(res, 401, { error: 'unauthorized' })
          else if (rejection === 403) sendJson(res, 403, { error: 'forbidden' })
          else sendJson(res, 503, { error: 'authorization unavailable' })
          return
        }
        await dispatch(req, res)
      },
    })
    const detach = () => {
      if (!active) return
      active = false
      if (attached === detach) attached = null
      if (typeof dispose === 'function') dispose()
    }
    attached = detach
    return detach
  }

  return {
    prefix,
    register,
    // Вызов внутри процесса для модульных тестов, не HTTP-регистрация.
    async handle(req, res) {
      if (!rejectCrossSite(req, res)) await dispatch(req, res)
    },
    attach,
    paths: () => [...routes.keys()].sort(),
  }
}
