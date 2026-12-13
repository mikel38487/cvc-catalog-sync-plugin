/**
 * HTTP-слой: решение connection, фильтр cross-site и таблица подмаршрутов.
 *
 * Запуск: node --test test/http.test.mjs
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'

import {
  BODY_LIMIT,
  CVC_PREFIX,
  HttpError,
  createRouter,
  isCrossSite,
  isJsonRequest,
  methodNotAllowed,
  readJsonBody,
  sendJson,
} from '../lib/http.js'

/** Запрос с телом на следующем тике. */
function makeReq({ method = 'GET', url = '/cvc/health', headers = {}, body } = {}) {
  const req = new EventEmitter()
  req.method = method
  req.url = url
  req.headers = headers
  req.destroyed = false
  req.destroy = () => { req.destroyed = true }
  process.nextTick(() => {
    if (body !== undefined) {
      const buffer = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))
      req.emit('data', buffer)
    }
    req.emit('end')
  })
  return req
}

/** Ответ, запоминающий статус, заголовки и тело. */
function makeRes() {
  const captured = { status: 0, headers: {}, body: '', headersSent: false, writableEnded: false }
  return {
    captured,
    setHeader(name, value) { captured.headers[name] = value },
    writeHead(status, headers) {
      captured.status = status
      captured.headers = { ...captured.headers, ...headers }
      captured.headersSent = true
    },
    end(body) {
      captured.body = body ?? ''
      captured.writableEnded = true
    },
  }
}

/** Вызвать обработчик и разобрать JSON. */
async function call(router, options) {
  const res = makeRes()
  await router.handle(makeReq(options), res)
  let json = null
  try {
    json = JSON.parse(res.captured.body)
  } catch {
    json = null
  }
  return { ...res.captured, json }
}

test('sendJson отвечает JSON без кэша и с nosniff', () => {
  const res = makeRes()
  sendJson(res, 201, { a: 1 })
  assert.equal(res.captured.status, 201)
  assert.equal(res.captured.headers['content-type'], 'application/json; charset=utf-8')
  assert.equal(res.captured.headers['cache-control'], 'no-store')
  assert.equal(res.captured.headers['x-content-type-options'], 'nosniff')
  assert.equal(res.captured.body, '{"a":1}')
})

test('isJsonRequest понимает параметры и регистр', () => {
  assert.equal(isJsonRequest({ headers: { 'content-type': 'application/json' } }), true)
  assert.equal(isJsonRequest({ headers: { 'content-type': 'Application/JSON; charset=utf-8' } }), true)
  assert.equal(isJsonRequest({ headers: { 'content-type': 'text/plain' } }), false)
  assert.equal(isJsonRequest({ headers: {} }), false)
})

test('isCrossSite ловит только cross-site', () => {
  assert.equal(isCrossSite({ headers: { 'sec-fetch-site': 'cross-site' } }), true)
  assert.equal(isCrossSite({ headers: { 'sec-fetch-site': 'same-origin' } }), false)
  assert.equal(isCrossSite({ headers: {} }), false)
})

test('methodNotAllowed пишет Allow и 405', () => {
  const res = makeRes()
  methodNotAllowed(res, ['GET', 'PUT'])
  assert.equal(res.captured.status, 405)
  assert.equal(res.captured.headers.allow, 'GET, PUT')
})

test('readJsonBody читает тело и пустое тело как {}', async () => {
  assert.deepEqual(await readJsonBody(makeReq({ body: { a: 1 } })), { a: 1 })
  assert.deepEqual(await readJsonBody(makeReq({})), {})
})

test('readJsonBody на битом JSON бросает HttpError 400', async () => {
  await assert.rejects(readJsonBody(makeReq({ body: '{oops' })), (error) => error instanceof HttpError && error.status === 400)
})

test('readJsonBody на теле сверх лимита бросает HttpError 413', async () => {
  const huge = Buffer.alloc(BODY_LIMIT + 1, 0x20)
  await assert.rejects(readJsonBody(makeReq({ body: huge })), (error) => error instanceof HttpError && error.status === 413)
})

test('readJsonBody режет сразу по своему лимиту', async () => {
  await assert.rejects(readJsonBody(makeReq({ body: '{"a":"0123456789"}' }), 8), (error) => error.status === 413)
})

test('роутер отвечает 404 на неизвестный подмаршрут', async () => {
  const router = createRouter()
  const answer = await call(router, { url: '/cvc/nope' })
  assert.equal(answer.status, 404)
  assert.deepEqual(answer.json, { error: 'not found' })
})

test('роутер отвечает 404 вне своего префикса', async () => {
  const router = createRouter()
  assert.equal((await call(router, { url: '/cvc-catalog-sync/state' })).status, 404)
  assert.equal((await call(router, { url: '/api/x' })).status, 404)
})

test('фенс cross-site отвечает 403 раньше всего остального', async () => {
  const router = createRouter()
  router.register('state', (req, res) => sendJson(res, 200, { ok: true }))
  const answer = await call(router, { url: '/cvc/state', headers: { 'sec-fetch-site': 'cross-site' } })
  assert.equal(answer.status, 403)
  assert.equal(answer.json.error, 'forbidden')
})

test('PUT без application/json отвечает 415', async () => {
  const router = createRouter()
  router.register('config', (req, res) => sendJson(res, 200, { ok: true }))
  const answer = await call(router, { method: 'PUT', url: '/cvc/config', headers: { 'content-type': 'text/plain' }, body: '{}' })
  assert.equal(answer.status, 415)
})

test('POST без application/json тоже 415, GET без content-type проходит', async () => {
  const router = createRouter()
  router.register('run', (req, res) => sendJson(res, 200, { ok: true }))
  router.register('health', (req, res) => sendJson(res, 200, { ok: true }))
  assert.equal((await call(router, { method: 'POST', url: '/cvc/run', body: '{}' })).status, 415)
  assert.equal((await call(router, { url: '/cvc/health' })).status, 200)
})

test('PUT с настоящим JSON доходит до обработчика', async () => {
  const router = createRouter()
  router.register('config', (req, res) => sendJson(res, 200, { ok: true }))
  const answer = await call(router, {
    method: 'PUT',
    url: '/cvc/config',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: { config: {} },
  })
  assert.equal(answer.status, 200)
  assert.deepEqual(answer.json, { ok: true })
})

test('зарегистрированный подмаршрут с хвостовым слэшем и query находит обработчик', async () => {
  const router = createRouter()
  router.register('/state/', (req, res) => sendJson(res, 200, { who: 'state' }))
  assert.equal((await call(router, { url: '/cvc/state/?x=1' })).json.who, 'state')
  assert.equal((await call(router, { url: '/cvc/state' })).json.who, 'state')
})

test('disposer снимает только свою регистрацию', async () => {
  const router = createRouter()
  const disposeState = router.register('state', (req, res) => sendJson(res, 200, { ok: 'state' }))
  router.register('health', (req, res) => sendJson(res, 200, { ok: 'health' }))
  disposeState()
  // Повторный вызов disposer не должен снять чужой маршрут с тем же именем.
  const replacement = router.register('state', (req, res) => sendJson(res, 200, { ok: 'replaced' }))
  disposeState()
  assert.equal((await call(router, { url: '/cvc/state' })).json.ok, 'replaced')
  assert.equal((await call(router, { url: '/cvc/health' })).json.ok, 'health')
  replacement()
  assert.equal((await call(router, { url: '/cvc/state' })).status, 404)
})

test('вторая регистрация того же пути бросает', () => {
  const router = createRouter()
  router.register('state', () => {})
  assert.throws(() => router.register('state', () => {}), /already registered/)
})

test('ошибка в обработчике превращается в 500 с текстом', async () => {
  const messages = []
  const router = createRouter({ log: (line) => messages.push(line) })
  router.register('boom', () => { throw new Error('nope') })
  const answer = await call(router, { url: '/cvc/boom' })
  assert.equal(answer.status, 500)
  assert.deepEqual(answer.json, { error: 'nope' })
  assert.match(messages.join(' '), /boom failed: nope/)
})

test('HttpError из обработчика даёт свой статус без лога', async () => {
  const messages = []
  const router = createRouter({ log: (line) => messages.push(line) })
  router.register('bad', () => { throw new HttpError(400, 'bad input') })
  const answer = await call(router, { url: '/cvc/bad' })
  assert.equal(answer.status, 400)
  assert.equal(messages.length, 0)
})

test('attach регистрирует ровно один prefix-маршрут /cvc при штатной авторизации', async () => {
  const routes = []
  const router = createRouter()
  const dispose = router.attach({ register(route) { routes.push(route); return () => {} } }, { requestRejection: () => undefined })
  assert.equal(routes.length, 1)
  assert.equal(routes[0].kind, 'prefix')
  assert.equal(routes[0].path, CVC_PREFIX)
  assert.equal(CVC_PREFIX, '/cvc')
  dispose()
})

test('DSH 0.3: attach использует auth required и Peer от WebServer, не вызывая admit повторно', async () => {
  const routes = []
  let admitCalls = 0
  let dispatched = 0
  const router = createRouter()
  router.register('health', (_req, res) => {
    dispatched += 1
    sendJson(res, 200, { ok: true })
  })
  const connection = {
    admit() {
      admitCalls += 1
      throw new Error('must not admit twice')
    },
  }
  const dispose = router.attach({ register(route) { routes.push(route); return () => {} } }, connection)
  assert.equal(routes.length, 1, 'DSH 0.3 connection is compatible')
  assert.equal(routes[0].auth, 'required')
  const handler = routes[0].handler
  const headers = { host: '127.0.0.1', cookie: 'test-session' }
  const peer = {
    id: 'owner-peer',
    ctx: {},
    principal: { kind: 'owner' },
    signal: { aborted: false },
    interactions: 'answer',
    dispose: async () => {},
  }
  const withPeer = (value) => (req, res) => handler(req, res, value)

  const allowed = await call({ handle: withPeer(peer) }, { method: 'GET', url: '/cvc/health?probe=1', headers })
  assert.equal(allowed.status, 200)
  assert.deepEqual(allowed.json, { ok: true })
  assert.equal(dispatched, 1)

  const aborted = await call({ handle: withPeer({ ...peer, signal: { aborted: true } }) }, { headers })
  assert.equal(aborted.status, 401)
  assert.equal(dispatched, 1)
  const crossSite = await call({ handle: withPeer(peer) }, { headers: { 'sec-fetch-site': 'cross-site' } })
  assert.equal(crossSite.status, 403)
  assert.equal(dispatched, 1)
  assert.equal(admitCalls, 0, 'WebServer owns admission')
  dispose()
})

test('DSH 0.3: attach не пропускает запрос без валидного WebServer Peer', async () => {
  const router = createRouter()
  let dispatched = 0
  let admitCalls = 0
  router.register('health', () => { dispatched += 1 })
  let handler
  const webServer = { register(route) { handler = route.handler; return () => {} } }
  router.attach(webServer, { admit() { admitCalls += 1 } })
  const validPeer = {
    id: 'peer',
    ctx: {},
    principal: { kind: 'owner' },
    signal: { aborted: false },
    interactions: 'answer',
    dispose: async () => {},
  }
  const peers = [
    undefined,
    null,
    true,
    [],
    {},
    { ...validPeer, id: '' },
    { ...validPeer, ctx: null },
    { ...validPeer, principal: {} },
    { ...validPeer, signal: null },
    { ...validPeer, signal: [] },
    { ...validPeer, signal: {} },
    { ...validPeer, signal: { aborted: 'yes' } },
    { ...validPeer, interactions: 'invalid' },
    { ...validPeer, dispose: true },
  ]
  for (const peer of peers) {
    const answer = await call({ handle: (req, res) => handler(req, res, peer) })
    assert.equal(answer.status, 503)
    assert.deepEqual(answer.json, { error: 'authorization unavailable' })
  }
  assert.equal(dispatched, 0)
  assert.equal(admitCalls, 0)
})

test('attach без совместимого connection не регистрирует маршрут и снимает прежний', () => {
  let registrations = 0
  let active = false
  const webServer = {
    register() {
      registrations += 1
      active = true
      return () => { active = false }
    },
  }
  const router = createRouter()
  router.attach(webServer)()
  assert.equal(registrations, 0)
  assert.equal(active, false)

  router.attach(webServer, { requestRejection: () => undefined })
  assert.equal(active, true)
  router.attach(webServer, {})()
  assert.equal(registrations, 1)
  assert.equal(active, false)
})

test('prefix применяет решение connection до любого обработчика и сохраняет фильтр cross-site', async () => {
  const router = createRouter()
  const paths = { state: 'GET', health: 'GET', balance: 'GET', coefficients: 'GET', config: 'PUT', run: 'POST' }
  let dispatched = 0
  for (const path of Object.keys(paths)) {
    router.register(path, (_req, res) => {
      dispatched += 1
      sendJson(res, 200, { ok: true })
    })
  }
  const checked = []
  const connection = {
    rejection: 401,
    requestRejection({ headers }) {
      checked.push(headers)
      return this.rejection
    },
  }
  let handler
  router.attach({ register(route) { handler = route.handler; return () => {} } }, connection)
  const headers = { 'content-type': 'application/json' }
  for (const [path, method] of Object.entries(paths)) {
    const answer = await call({ handle: handler }, { method, url: `/cvc/${path}`, headers })
    assert.equal(answer.status, 401, path)
    assert.deepEqual(answer.json, { error: 'unauthorized' })
  }
  assert.equal(dispatched, 0)
  assert.equal(checked.length, Object.keys(paths).length)
  assert.ok(checked.every((requestHeaders) => requestHeaders === headers))

  connection.rejection = 403
  assert.equal((await call({ handle: handler })).status, 403)
  assert.equal(dispatched, 0)
  connection.rejection = undefined
  const allowed = await call({ handle: handler })
  assert.equal(allowed.status, 200)
  assert.deepEqual(allowed.json, { ok: true })

  const previousChecks = checked.length
  const crossSite = await call({ handle: handler }, { headers: { 'sec-fetch-site': 'cross-site' } })
  assert.equal(crossSite.status, 403)
  assert.equal(checked.length, previousChecks)
  assert.equal(dispatched, 1)
})

test('prefix прекращает обработку при ошибке или неизвестном решении connection', async () => {
  const router = createRouter()
  let dispatched = 0
  router.register('health', () => { dispatched += 1 })
  let handler
  const webServer = { register(route) { handler = route.handler; return () => {} } }
  for (const requestRejection of [() => { throw new Error('authorizer details') }, () => null]) {
    router.attach(webServer, { requestRejection })
    const answer = await call({ handle: handler })
    assert.equal(answer.status, 503)
    assert.deepEqual(answer.json, { error: 'authorization unavailable' })
  }
  assert.equal(dispatched, 0)
})

test('attach без webServer.register бросает', () => {
  assert.throws(() => createRouter().attach({}), /webServer.register/)
  assert.throws(() => createRouter().attach(undefined), /webServer.register/)
})

test('attach идемпотентен: повторный вызов заменяет регистрацию /cvc', () => {
  const live = []
  const webServer = {
    register(route) {
      live.push(route)
      return () => {
        const index = live.indexOf(route)
        if (index >= 0) live.splice(index, 1)
      }
    },
  }
  const router = createRouter()
  const connection = { requestRejection: () => undefined }
  const first = router.attach(webServer, connection)
  assert.equal(live.length, 1)
  const second = router.attach(webServer, connection)
  assert.equal(live.length, 1, 'на сервере остаётся ровно один prefix-маршрут')
  assert.equal(live[0].path, CVC_PREFIX)
  second()
  assert.equal(live.length, 0)
  // Старый disposer после замены не должен снять чужую (новую) регистрацию.
  first()
  assert.equal(live.length, 0)
})

test('paths перечисляет зарегистрированные подмаршруты', () => {
  const router = createRouter({ prefix: '/custom' })
  router.register('b', () => {})
  router.register('/a/', () => {})
  assert.deepEqual(router.paths(), ['a', 'b'])
  assert.equal(router.prefix, '/custom')
})
