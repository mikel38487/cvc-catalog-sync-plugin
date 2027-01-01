/**
 * HTTP-контракт 2.0.0 на живом `apply()`: `GET /cvc/state`, `PUT /cvc/config`,
 * `POST /cvc/run` (порт test/settings-api.mjs 1.0.0 на новые маршруты).
 *
 * Настоящий профиль DSH не читается и не пишется: `configEditor`, веб-сервер и
 * сеть поддельные, но путь запроса проходит через настоящий `createRouter`,
 * гейтинг `apply()` и `lib/state.js`.
 *
 * Запуск: node --test test/api.test.mjs
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test, { afterEach } from 'node:test'

import { apply, SELF_ROW_ID, VERSION } from '../index.js'
import { Config } from '../lib/config.js'
import { reconcileConfig } from './helpers/volatile.mjs'

const INSTALLER = 'const reasoningLevels = {"m-a":["low","high"],"m-b":["none","high"]};'
const SECRET = 'secret-test-key'

/**
 * Живые стенды.
 *
 * `apply()` больше не ставит обёртку на `globalThis.fetch` и не перебирает
 * домены, но стенды всё равно снимаются после теста: так проверяются
 * эффекты плагина и таймеры. Повторный `dispose()` безопасен.
 */
const liveHarnesses = new Set()

afterEach(() => {
  for (const harness of [...liveHarnesses]) {
    liveHarnesses.delete(harness)
    harness.dispose()
  }
})

const CATALOG = [
  { id: 'm-a', display_name: 'Vendor · Model A', context_window: 1000, max_output_tokens: 100, supports_vision: true, supports_reasoning: true, output_modalities: ['text'] },
  { id: 'm-b', display_name: 'Vendor · Model B', context_window: 2000, max_output_tokens: 500, supports_vision: false, supports_reasoning: true, output_modalities: ['text'] },
]

const model = (id, extra = {}) => ({
  id, name: id, contextWindow: 1000, maxTokens: 100, input: ['text'], reasoningEfforts: false, ...extra,
})

/**
 * Подменить глобальный fetch: каталог и установщик уровней.
 * @param {{ catalog?: any[], installer?: string, fail?: Error | null, readCatalog?: (url: string, init: object) => any, readLevels?: () => Promise<string> }} [options]
 */
function installFetch(options = {}) {
  const calls = []
  const original = globalThis.fetch
  const state = { fail: options.fail ?? null, catalog: options.catalog ?? CATALOG, installer: options.installer ?? INSTALLER }
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    if (state.fail !== null) throw state.fail
    const href = String(url)
    if (href.endsWith('/models')) {
      const rows = options.readCatalog === undefined ? state.catalog : await options.readCatalog(href, init)
      return { ok: true, status: 200, json: async () => ({ data: rows }), text: async () => '' }
    }
    return { ok: true, status: 200, json: async () => ({}), text: options.readLevels ?? (async () => state.installer) }
  }
  return { calls, state, restore: () => { globalThis.fetch = original } }
}

/**
 * Фейковый cordis-контекст (как в gating.test.mjs, минимум для index.apply).
 */
function makeCtx() {
  const effects = []
  const listeners = new Map()
  const services = {}
  const ctx = {
    fiber: { id: 'cvc-fiber' },
    logger: null,
    get(name) {
      return services[name]
    },
    on(event, callback) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(callback)
      return () => listeners.set(event, (listeners.get(event) ?? []).filter((item) => item !== callback))
    },
    effect(callback) {
      const dispose = callback()
      effects.push(dispose)
      return dispose
    },
    inject(deps, callback) {
      const child = Object.create(ctx)
      const injection = { deps, callback, child, done: false }
      if (deps.every((dep) => services[dep] !== undefined)) {
        injection.done = true
        callback(child)
      }
    },
  }
  return {
    ctx,
    effects,
    listeners,
    services,
    provide(name, service) {
      services[name] = service
      ctx[name] = service
    },
    emit(event, ...args) {
      for (const callback of listeners.get(event) ?? []) callback(...args)
    },
    dispose() {
      while (effects.length > 0) {
        const dispose = effects.pop()
        if (typeof dispose === 'function') dispose()
      }
    },
  }
}

/** Поддельный веб-сервер: складывает маршруты и умеет отвечать на запрос. */
function makeWebServer() {
  const routes = []
  return {
    routes,
    register(route) {
      routes.push(route)
      return () => {
        const index = routes.indexOf(route)
        if (index >= 0) routes.splice(index, 1)
      }
    },
    async call({ method = 'GET', path = '/state', headers = {}, body } = {}) {
      const route = routes.find((item) => item.path === '/cvc')
      assert.ok(route !== undefined, 'prefix-маршрут /cvc не зарегистрирован')
      const req = new EventEmitter()
      req.method = method
      req.url = `/cvc${path}`
      req.headers = headers
      req.destroy = () => {}
      process.nextTick(() => {
        if (body !== undefined) req.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)))
        req.emit('end')
      })
      const res = {
        captured: { status: 0, headers: {}, body: '', headersSent: false, writableEnded: false },
        setHeader(name, value) { this.captured.headers[name.toLowerCase()] = value },
        writeHead(status, extra) {
          this.captured.status = status
          this.captured.headers = { ...this.captured.headers, ...(extra ?? {}) }
          this.captured.headersSent = true
        },
        end(chunk) {
          this.captured.body = chunk ?? ''
          this.captured.writableEnded = true
        },
      }
      const peer = route.auth === 'required'
        ? {
          id: 'web-owner',
          ctx: {},
          principal: { kind: 'owner' },
          signal: { aborted: false },
          interactions: 'answer',
          dispose: async () => {},
        }
        : undefined
      await route.handler(req, res, peer)
      let json = null
      try {
        json = JSON.parse(res.captured.body)
      } catch {
        json = null
      }
      return { ...res.captured, json }
    },
  }
}

/**
 * Поддельный configEditor: своя строка плагина, маршруты провайдеров,
 * allowlist сабагентов и запись «как в DSH» — колбэк получает current.
 */
function makeEditor({ models = [], allowlist = [], pluginConfig = {} } = {}) {
  const row = { options: { id: SELF_ROW_ID, config: pluginConfig } }
  const llm = {
    options: {
      id: 'llm-pi-ai',
      config: { providers: { cheapvibecode: { baseURL: 'https://ru.cheapvibecode.ru/v1', models } } },
    },
  }
  const subagents = { options: { id: 'subagent-model-selection-settings', config: { allowedModels: allowlist } } }
  const writes = []
  const editor = {
    documentPath: 'C:/tmp/cordis.patch.yml',
    entries: () => [row, llm, subagents],
    configuration: () => [{ entry: row, inherited: {}, override: { ...row.options.config } }],
    async edit(entry, change) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      const next = change(structuredClone(entry.options.config), {})
      entry.options.config = next
      writes.push({ id: entry.options.id, value: next })
    },
  }
  return { editor, writes, row, llm, subagents }
}

/**
 * Полный стенд: сервисы профиля, веб-сервер, инструменты, apply().
 * @param {{ editor?: ReturnType<typeof makeEditor>, raw?: Record<string, unknown>, logger?: object, connection?: { requestRejection?: (request: any) => 401 | 403 | undefined, admit?: (request: any) => { peer: object } | { rejection: 401 | 403 | 503 } } }} [options]
 */
function boot(options = {}) {
  const harness = makeCtx()
  const webServer = makeWebServer()
  const tools = {
    names: [],
    specs: [],
    register(spec) {
      this.names.push(spec.name)
      this.specs.push(spec)
      return () => {
        const index = this.names.indexOf(spec.name)
        if (index >= 0) this.names.splice(index, 1)
        const specIndex = this.specs.indexOf(spec)
        if (specIndex >= 0) this.specs.splice(specIndex, 1)
      }
    },
  }
  const bundle = options.editor ?? makeEditor()
  harness.provide('configEditor', bundle.editor)
  harness.provide('tools', tools)
  harness.provide('credentials', { resolve: async () => ({ value: SECRET, source: 'test' }) })
  harness.provide('webServer', webServer)
  harness.provide('connection', options.connection ?? { requestRejection: () => undefined })
  harness.ctx.logger = options.logger ?? null
  const active = Config(options.raw ?? {
    features: { catalogSync: true, coefficients: false, balance: false },
    catalog: { autoSync: false },
  })
  const edit = bundle.editor.edit.bind(bundle.editor)
  bundle.editor.edit = async (entry, change) => {
    await edit(entry, change)
    if (entry === bundle.row) reconcileConfig(active, entry.options.config, harness.emit)
  }
  apply(harness.ctx, active)
  liveHarnesses.add(harness)
  return { harness, webServer, tools, ...bundle }
}

/** JSON-заголовки для POST/PUT. */
const json = { 'content-type': 'application/json' }

test('GET /cvc/state отдаёт версию, конфиг, форму, путь и id строки', async () => {
  const { webServer } = boot()
  const answer = await webServer.call({ path: '/state' })
  assert.equal(answer.status, 200)
  assert.equal(answer.json.version, VERSION)
  assert.equal(answer.json.rowId, SELF_ROW_ID)
  assert.equal(answer.json.patchPath, 'C:/tmp/cordis.patch.yml')
  assert.equal(answer.json.configShape, 'v2')
  assert.equal(answer.json.config.features.catalogSync, true)
  assert.equal(answer.json.config.catalog.autoSync, false)
  assert.equal(answer.json.lastRun, null)
  assert.equal(answer.json.status.running, false)
  assert.equal(answer.json.status.error, '')
})

test('DSH 0.3 WebServer Peer монтирует /cvc/state через полный apply()', async () => {
  let admitCalls = 0
  const connection = {
    admit() {
      admitCalls += 1
      return { rejection: 503 }
    },
  }
  const { webServer, harness } = boot({
    connection,
    raw: {
      features: { catalogSync: true, coefficients: false, balance: true },
      catalog: { autoSync: false },
    },
  })
  try {
    assert.equal(webServer.routes[0].auth, 'required')
    const answer = await webServer.call({ path: '/state', headers: { host: '127.0.0.1' } })
    assert.equal(answer.status, 200)
    assert.equal(answer.json.version, VERSION)
    assert.equal(answer.json.config.features.balance, true)
    assert.equal(admitCalls, 0, 'WebServer owns authentication')
  } finally {
    harness.dispose()
  }
})

test('PUT /cvc/config валидирует, пишет и сразу применяет переключатель', async () => {
  const { webServer, writes, harness } = boot()
  const answer = await webServer.call({
    method: 'PUT',
    path: '/config',
    headers: json,
    body: { config: { features: { catalogSync: false } } },
  })
  assert.equal(answer.status, 200, JSON.stringify(answer.json))
  assert.equal(answer.json.ok, true)
  assert.equal(answer.json.config.features.catalogSync, false)
  assert.equal(answer.json.features.catalogSync, false)
  assert.equal(writes.length, 1)
  assert.equal(writes[0].id, SELF_ROW_ID)
  assert.equal(writes[0].value.features.catalogSync, false)

  // Функция размонтирована без перезапуска: маршрут прогона отвечает 404.
  const run = await webServer.call({ method: 'POST', path: '/run', headers: json, body: { action: 'plan' } })
  assert.equal(run.status, 404)
  assert.equal((await webServer.call({ path: '/state' })).json.config.features.catalogSync, false)
  harness.dispose()
})

test('PUT /cvc/config отклоняет неверные значения с понятными полями', async () => {
  const { webServer, writes } = boot()
  const answer = await webServer.call({
    method: 'PUT',
    path: '/config',
    headers: json,
    body: {
      config: {
        providers: { baseURL: 'not a url', timeoutMs: 0 },
        catalog: { minModelRatio: 5, installerUrls: [] },
      },
    },
  })
  assert.equal(answer.status, 400)
  const fields = answer.json.fields.join(' ')
  assert.match(fields, /providers\.baseURL/)
  assert.match(fields, /providers\.timeoutMs/)
  assert.match(fields, /catalog\.minModelRatio/)
  assert.match(fields, /catalog\.installerUrls/)
  assert.equal(writes.length, 0, 'invalid config must not be written')
})

test('PUT /cvc/config принимает конфиг и без обёртки {config}', async () => {
  const { webServer, writes } = boot()
  const answer = await webServer.call({
    method: 'PUT',
    path: '/config',
    headers: json,
    body: { catalog: { intervalHours: 6 } },
  })
  assert.equal(answer.status, 200, JSON.stringify(answer.json))
  assert.equal(answer.json.config.catalog.intervalHours, 6)
  assert.equal(writes.length, 1)
})

test('PUT /cvc/config требует application/json — 415', async () => {
  const { webServer, writes } = boot()
  const answer = await webServer.call({
    method: 'PUT',
    path: '/config',
    headers: { 'content-type': 'text/plain' },
    body: '{}',
  })
  assert.equal(answer.status, 415)
  assert.equal(writes.length, 0)
})

test('GET на PUT-маршрут — 405 с Allow, POST на GET-маршрут — 405', async () => {
  const { webServer } = boot()
  const configByGet = await webServer.call({ path: '/config' })
  assert.equal(configByGet.status, 405)
  assert.equal(configByGet.headers.allow, 'PUT')
  const stateByPost = await webServer.call({ method: 'POST', path: '/state', headers: json, body: {} })
  assert.equal(stateByPost.status, 405)
  assert.equal(stateByPost.headers.allow, 'GET')
})

test('фенс cross-site отклоняется на всех маршрутах функций', async () => {
  const { webServer } = boot()
  assert.equal((await webServer.call({ path: '/state', headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  assert.equal((await webServer.call({ method: 'POST', path: '/run', headers: { ...json, 'sec-fetch-site': 'cross-site' }, body: {} })).status, 403)
})

test('решение connection защищает чтение и запись, а авторизованный запрос проходит', async () => {
  const connection = {
    rejection: 401,
    requestRejection() { return this.rejection },
  }
  const { webServer, writes, harness } = boot({ connection })
  try {
    const read = await webServer.call({ path: '/state' })
    assert.equal(read.status, 401)
    assert.deepEqual(read.json, { error: 'unauthorized' })
    connection.rejection = 403
    const write = await webServer.call({ method: 'PUT', path: '/config', headers: json, body: {} })
    assert.equal(write.status, 403)
    assert.deepEqual(write.json, { error: 'forbidden' })
    assert.equal(writes.length, 0)
    connection.rejection = undefined
    assert.equal((await webServer.call({ path: '/state' })).status, 200)
  } finally {
    harness.dispose()
  }
})

test('неизвестный маршрут отвечает 404', async () => {
  const { webServer } = boot()
  assert.equal((await webServer.call({ path: '/unknown' })).status, 404)
})

test('POST /cvc/run plan показывает дифф, ничего не пишет, итог виден в /state', async () => {
  const net = installFetch()
  try {
    const { webServer, writes } = boot({ editor: makeEditor({ models: [model('old')], allowlist: [] }) })
    const answer = await webServer.call({ method: 'POST', path: '/run', headers: json, body: { action: 'plan' } })
    assert.equal(answer.status, 200, JSON.stringify(answer.json))
    assert.equal(answer.json.action, 'plan')
    assert.equal(answer.json.ok, true, answer.json.error)
    assert.equal(answer.json.applied, false)
    assert.equal(answer.json.catalogModels, 2)
    assert.deepEqual([...answer.json.added].sort(), ['m-a', 'm-b'])
    assert.match(answer.json.levelsSource, /idhw/)
    assert.equal(writes.length, 0)

    const state = await webServer.call({ path: '/state' })
    assert.equal(state.json.lastRun.action, 'plan')
    assert.equal(state.json.lastRun.ok, true)
    assert.equal(state.json.lastRun.added.length, 2)
  } finally {
    net.restore()
  }
})

test('POST /cvc/run apply пишет models и allowedModels', async () => {
  const net = installFetch()
  try {
    const bundle = makeEditor({ models: [model('old')], allowlist: [{ provider: 'cheapvibecode', model: 'old' }] })
    const { webServer, writes } = boot({ editor: bundle })
    const answer = await webServer.call({ method: 'POST', path: '/run', headers: json, body: { action: 'apply' } })
    assert.equal(answer.status, 200, JSON.stringify(answer.json))
    assert.equal(answer.json.ok, true, answer.json.error)
    assert.equal(answer.json.applied, true)
    assert.equal(answer.json.removed.length, 1)
    assert.equal(writes.length, 2, 'models plus allowlist')
    assert.deepEqual(
      bundle.llm.options.config.providers.cheapvibecode.models.map((entry) => entry.id),
      ['m-a', 'm-b'],
    )
    assert.deepEqual(bundle.subagents.options.config.allowedModels, [
      { provider: 'cheapvibecode', model: 'm-a' },
      { provider: 'cheapvibecode', model: 'm-b' },
    ])
    const state = await webServer.call({ path: '/state' })
    assert.equal(state.json.lastRun.action, 'apply')
    assert.equal(state.json.lastRun.applied, true)
  } finally {
    net.restore()
  }
})

test('POST /cvc/run: неизвестный action — 400 до сети', async () => {
  const net = installFetch()
  try {
    const { webServer } = boot()
    for (const action of ['reset', 'apply-all', null]) {
      const answer = await webServer.call({ method: 'POST', path: '/run', headers: json, body: { action } })
      assert.equal(answer.status, 400, String(action))
      assert.match(answer.json.error, /action must be/)
    }
  } finally {
    net.restore()
  }
})

test('POST /cvc/run: guard отдаёт 409, force обходит и пишет предупреждение', async () => {
  const current = []
  for (let index = 0; index < 10; index += 1) current.push(model(`m-${index}`))
  const net = installFetch({ catalog: [{ id: 'only', display_name: 'Only', context_window: 1000, max_output_tokens: 100 }] })
  try {
    const { webServer, writes } = boot({ editor: makeEditor({ models: current, allowlist: [] }) })
    const refused = await webServer.call({ method: 'POST', path: '/run', headers: json, body: { action: 'apply' } })
    assert.equal(refused.status, 409, JSON.stringify(refused.json))
    assert.equal(refused.json.ok, false)
    assert.match(refused.json.error, /guard:/)
    assert.equal(writes.length, 0)

    const forced = await webServer.call({ method: 'POST', path: '/run', headers: json, body: { action: 'apply', force: true } })
    assert.equal(forced.status, 200, JSON.stringify(forced.json))
    assert.equal(forced.json.ok, true, forced.json.error)
    assert.equal(forced.json.applied, true)
    assert.match(forced.json.warnings.join(' '), /force: model-count guard bypassed/)
  } finally {
    net.restore()
  }
})

test('POST /cvc/run: stale каталог — plan с предупреждением, apply 409, force пишет', async () => {
  const net = installFetch()
  try {
    const { webServer, writes } = boot({ editor: makeEditor({ models: [model('old')], allowlist: [] }) })
    // Первый plan прогревает общий кэш каталога.
    const warm = await webServer.call({ method: 'POST', path: '/run', headers: json, body: { action: 'plan' } })
    assert.equal(warm.json.ok, true)

    net.state.fail = new Error('network down')
    const plan = await webServer.call({ method: 'POST', path: '/run', headers: json, body: { action: 'plan' } })
    assert.equal(plan.status, 200)
    assert.equal(plan.json.ok, true)
    assert.match(plan.json.warnings.join(' '), /catalog is stale/)

    const refused = await webServer.call({ method: 'POST', path: '/run', headers: json, body: { action: 'apply' } })
    assert.equal(refused.status, 409, JSON.stringify(refused.json))
    assert.match(refused.json.error, /catalog is stale/)
    assert.equal(writes.length, 0)

    const forced = await webServer.call({ method: 'POST', path: '/run', headers: json, body: { action: 'apply', force: true } })
    assert.equal(forced.status, 200, JSON.stringify(forced.json))
    assert.equal(forced.json.ok, true, forced.json.error)
    assert.match(forced.json.warnings.join(' '), /force: stale catalog applied/)
    assert.equal(writes.length, 2)
  } finally {
    net.restore()
  }
})

test('POST /cvc/run: отсутствие ключа — понятная ошибка в теле, не 500', async () => {
  const net = installFetch()
  try {
    const { webServer, harness } = boot()
    harness.services.credentials.resolve = async () => ({ value: '' })
    const answer = await webServer.call({ method: 'POST', path: '/run', headers: json, body: { action: 'plan' } })
    assert.equal(answer.status, 200)
    assert.equal(answer.json.ok, false)
    assert.match(answer.json.error, /API key is not configured/)
  } finally {
    net.restore()
  }
})

test('POST /cvc/run: битый JSON — 400, не-JSON content-type — 415, GET — 405', async () => {
  const { webServer } = boot()
  const broken = await webServer.call({ method: 'POST', path: '/run', headers: json, body: '{' })
  assert.equal(broken.status, 400)
  assert.match(broken.json.error, /invalid JSON/)

  const plain = await webServer.call({ method: 'POST', path: '/run', headers: { 'content-type': 'text/plain' }, body: '{}' })
  assert.equal(plain.status, 415)

  const get = await webServer.call({ method: 'GET', path: '/run' })
  assert.equal(get.status, 405)
  assert.equal(get.headers.allow, 'POST')
})

test('ключ не попадает ни в ответы маршрутов, ни в лог', async () => {
  const net = installFetch()
  const lines = []
  try {
    const { webServer } = boot({ logger: { info: (line) => lines.push(line), warn: (line) => lines.push(line) } })
    const answers = [
      await webServer.call({ path: '/state' }),
      await webServer.call({ method: 'POST', path: '/run', headers: json, body: { action: 'plan' } }),
      await webServer.call({ method: 'POST', path: '/run', headers: json, body: { action: 'apply' } }),
    ]
    const dump = JSON.stringify(answers.map((answer) => answer.json))
    assert.equal(dump.includes(SECRET), false)
    assert.equal(dump.includes('Bearer'), false)
    assert.equal(dump.includes('authorization'), false)
    assert.equal(lines.join('\n').includes(SECRET), false)
  } finally {
    net.restore()
  }
})

test('выключенная функция не регистрирует ни маршрута, ни инструмента', async () => {
  const { webServer, tools } = boot({
    raw: {
      features: { catalogSync: false, coefficients: false, balance: false },
      catalog: { autoSync: false },
    },
  })
  const run = await webServer.call({ method: 'POST', path: '/run', headers: json, body: {} })
  assert.equal(run.status, 404)
  assert.deepEqual(tools.names, [])
})

test('при включённой функции инструмент cvc_catalog зарегистрирован', () => {
  const { tools } = boot()
  assert.deepEqual(tools.names, ['cvc_catalog'])
  assert.equal(tools.specs[0].name, 'cvc_catalog')
})

test('инструмент на живом стенде: apply пишет, потом «no difference»', async () => {
  const net = installFetch()
  try {
    const bundle = makeEditor({ models: [model('old')], allowlist: [] })
    const { tools, harness } = boot({ editor: bundle })
    const spec = tools.specs.find((entry) => entry.name === 'cvc_catalog')
    assert.ok(spec !== undefined)
    const signal = new AbortController().signal

    const planned = await spec.execute({ action: 'plan' }, { signal })
    assert.equal(planned.ok, true, planned.error)
    assert.deepEqual([...planned.added].sort(), ['m-a', 'm-b'])

    const applied = await spec.execute({ action: 'apply' }, { signal })
    assert.equal(applied.ok, true, applied.error)
    assert.equal(applied.applied, true)

    const again = await spec.execute({ action: 'apply' }, { signal })
    assert.equal(again.ok, true)
    assert.equal(again.applied, false)
    assert.match(spec.output.render({}, again)[0].text, /catalog: no difference/)

    const status = await spec.execute({ action: 'status' })
    assert.equal(status.action, 'status')
    assert.equal(status.catalogModels, 2)
    assert.equal(status.nextModels, 2)
    // Итог того же прогона виден и в общем состоянии плагина.
    assert.equal(harness.services.configEditor, bundle.editor)
  } finally {
    net.restore()
  }
})

test('инструмент на живом стенде: status и plan попадают в GET /cvc/state', async () => {
  const net = installFetch()
  try {
    const { tools, webServer } = boot({ editor: makeEditor({ models: [model('old')], allowlist: [] }) })
    const spec = tools.specs.find((entry) => entry.name === 'cvc_catalog')
    assert.deepEqual((await webServer.call({ path: '/state' })).json.status.running, false)
    const value = await spec.execute({ action: 'plan' }, { signal: new AbortController().signal })
    assert.equal(value.ok, true)
    const state = await webServer.call({ path: '/state' })
    assert.equal(state.json.lastRun.action, 'plan')
    assert.deepEqual([...state.json.lastRun.added].sort(), ['m-a', 'm-b'])
    assert.equal(state.json.status.running, false)
  } finally {
    net.restore()
  }
})

function deferred() {
  let resolve
  const promise = new Promise((finish) => { resolve = finish })
  return { promise, resolve }
}

const runCatalog = (web, action, force = false) => web.call({
  method: 'POST', path: '/run', headers: json, body: { action, force },
})

const readingUrls = (net) => net.calls.filter(({ url }) => url.endsWith('/models')).map(({ url }) => url)

function routeConfig(provider, syncAllowlist = false) {
  return { features: { coefficients: true, balance: false }, catalog: { provider, autoSync: false, syncAllowlist } }
}

test('каталог не пишет в не-CVC маршрут даже при прогретом кэше коэффициентов и force', async () => {
  const net = installFetch()
  const bundle = makeEditor({ models: [model('cvc-kept')] })
  const profiles = bundle.llm.options.config.providers
  profiles.other = { baseURL: 'https://provider.example/v1', models: [model('other-kept')] }
  const { harness, webServer, writes } = boot({ editor: bundle, raw: routeConfig('other', true) })
  try {
    const coefficients = await webServer.call({ path: '/coefficients' })
    assert.equal(coefficients.status, 200)
    assert.deepEqual(readingUrls(net), ['https://ru.cheapvibecode.ru/v1/models'])
    for (const action of ['plan', 'apply']) {
      const result = await runCatalog(webServer, action, true)
      assert.equal(result.status, 409)
      assert.match(result.json.error, /not a CVC route/)
    }
    assert.equal(readingUrls(net).length, 1)
    assert.deepEqual(writes, [])
    assert.deepEqual(profiles.other.models.map(({ id }) => id), ['other-kept'])
  } finally {
    harness.dispose()
    net.restore()
  }
})

test('смена маршрута не унаследует ожидание запроса, отменяет старую запись и сохраняет новый статус', { timeout: 2000 }, async () => {
  const oldStarted = deferred()
  const oldReply = deferred()
  const oldURL = 'https://ru.cheapvibecode.ru/v1/models'
  const newURL = 'https://second.cheapvibecode.ru/v1/models'
  const net = installFetch({
    readCatalog(url, init) {
      if (url === oldURL) {
        oldStarted.resolve(init.signal)
        return oldReply.promise
      }
      assert.equal(url, newURL)
      return [{ ...CATALOG[0], id: 'new-model' }]
    },
  })
  const bundle = makeEditor({ models: [model('old-kept')] })
  bundle.llm.options.config.providers.second = { baseURL: newURL.replace('/models', ''), models: [] }
  const { harness, webServer, llm, writes } = boot({ editor: bundle, raw: routeConfig('cheapvibecode') })
  try {
    const old = runCatalog(webServer, 'apply', true)
    const signal = await oldStarted.promise
    const save = await webServer.call({ method: 'PUT', path: '/config', headers: json, body: { config: routeConfig('second') } })
    assert.equal(save.status, 200)
    assert.equal(signal.aborted, true)

    // Заглушка намеренно игнорирует AbortSignal, новый прогон всё равно независим.
    const fresh = await runCatalog(webServer, 'apply')
    assert.equal(fresh.json.ok, true, fresh.json.error)
    assert.equal(fresh.json.provider, 'second')
    assert.deepEqual(fresh.json.added, ['new-model'])
    oldReply.resolve([{ ...CATALOG[0], id: 'old-late' }])
    const obsolete = await old
    assert.equal(obsolete.status, 409)
    assert.equal(obsolete.json.provider, 'cheapvibecode')
    assert.equal(obsolete.json.applied, false)
    assert.deepEqual(readingUrls(net), [oldURL, newURL])
    assert.deepEqual(writes.map(({ id }) => id), [SELF_ROW_ID, 'llm-pi-ai'])
    assert.deepEqual(llm.options.config.providers.cheapvibecode.models.map(({ id }) => id), ['old-kept'])
    const state = (await webServer.call({ path: '/state' })).json
    assert.equal(state.lastRun.provider, 'second')
    assert.equal(state.status.running, false)
  } finally {
    oldReply.resolve([])
    harness.dispose()
    net.restore()
  }
})

test('под блокировкой моделей повторно проверяется совпадение адреса и владельца строки', async () => {
  const net = installFetch()
  try {
    for (const changeTarget of [
      (entry) => { entry.options.config.providers.cheapvibecode.baseURL = 'https://other.cheapvibecode.ru/v1' },
      (entry) => { entry.parent = {} },
    ]) {
      const bundle = makeEditor({ models: [model('kept')] })
      const edit = bundle.editor.edit.bind(bundle.editor)
      bundle.editor.edit = (entry, update) => edit(entry, (current, inherited) => {
        if (entry === bundle.llm) changeTarget(entry)
        return update(structuredClone(entry.options.config ?? current), inherited)
      })
      const { harness, webServer, writes } = boot({ editor: bundle, raw: routeConfig('cheapvibecode', true) })
      try {
        const result = await runCatalog(webServer, 'apply', true)
        assert.equal(result.status, 409)
        assert.match(result.json.error, /provider route changed/)
        assert.deepEqual(writes, [])
        assert.deepEqual(bundle.llm.options.config.providers.cheapvibecode.models.map(({ id }) => id), ['kept'])
      } finally {
        harness.dispose()
      }
    }
  } finally {
    net.restore()
  }
})

test('allowlist не пишется после отключения цели; уже сохранённые модели отмечены как записанные', async () => {
  const net = installFetch()
  const bundle = makeEditor({ models: [model('kept')] })
  const edit = bundle.editor.edit.bind(bundle.editor)
  bundle.editor.edit = (entry, update) => edit(entry, (current, inherited) => {
    if (entry === bundle.subagents) bundle.llm.disabled = true
    return update(current, inherited)
  })
  const { harness, webServer, writes } = boot({ editor: bundle, raw: routeConfig('cheapvibecode', true) })
  try {
    const result = await runCatalog(webServer, 'apply')
    assert.equal(result.status, 200)
    assert.equal(result.json.applied, true)
    assert.match(result.json.warnings.join(' '), /allowed models not synced:.*route changed/)
    assert.deepEqual(writes.map(({ id }) => id), ['llm-pi-ai'])
  } finally {
    harness.dispose()
    net.restore()
  }
})

test('обычный и принудительный apply пишут один маршрут в порядке запуска', { timeout: 2000 }, async () => {
  const levelsStarted = deferred()
  const levelsReply = deferred()
  let reads = 0
  const net = installFetch({
    readCatalog: () => [{ ...CATALOG[0], id: `snapshot-${++reads}` }],
    async readLevels() {
      if (reads === 1) {
        levelsStarted.resolve()
        return levelsReply.promise
      }
      return INSTALLER
    },
  })
  const { harness, webServer, writes } = boot({ raw: routeConfig('cheapvibecode') })
  try {
    const first = runCatalog(webServer, 'apply')
    await levelsStarted.promise
    const second = runCatalog(webServer, 'apply', true)
    await new Promise(setImmediate)
    assert.equal(reads, 1)
    levelsReply.resolve(INSTALLER)
    assert.deepEqual((await first).json.added, ['snapshot-1'])
    assert.deepEqual((await second).json.added, ['snapshot-2'])
    assert.deepEqual(writes.map(({ value }) => value.providers.cheapvibecode.models[0].id), ['snapshot-1', 'snapshot-2'])
  } finally {
    levelsReply.resolve(INSTALLER)
    harness.dispose()
    net.restore()
  }
})

// ------------------------------------- один baseURL маршрута и повторы на нём

/** Ошибка подключения, какую undici отдаёт на таймаут соединения. */
function connectTimeout() {
  const cause = new Error('Connect Timeout Error (attempted address: ru.cheapvibecode.ru:443) (UND_ERR_CONNECT_TIMEOUT)')
  cause.code = 'UND_ERR_CONNECT_TIMEOUT'
  const error = new TypeError('fetch failed')
  error.name = 'TimeoutError'
  error.cause = cause
  return error
}

test('каталог не уходит на запасной домен: временный сбой повторяется только на baseURL маршрута', async () => {
  const net = installFetch({
    readCatalog(url) {
      if (url.startsWith('https://ru.cheapvibecode.ru')) throw connectTimeout()
      return CATALOG
    },
  })
  const bundle = makeEditor({ models: [model('old')] })
  const { harness, webServer } = boot({
    editor: bundle,
    raw: { ...routeConfig('cheapvibecode'), providers: { retries: 1 } },
  })
  try {
    const result = await runCatalog(webServer, 'plan')
    assert.equal(result.json.ok, false)
    assert.match(result.json.error, /timed out/)
    assert.deepEqual(readingUrls(net), [
      'https://ru.cheapvibecode.ru/v1/models',
      'https://ru.cheapvibecode.ru/v1/models',
    ], '1 + retries попыток на том же адресе, запасной домен не вызывался')
    for (const removed of ['endpointDomain', 'endpointAttempts', 'endpointFallback']) {
      assert.equal(removed in result.json, false, `поля ${removed} в ответе прогона нет`)
    }
  } finally {
    harness.dispose()
    net.restore()
  }
})

test('временные сбои на том же baseURL повторяются, и прогон завершается успехом', async () => {
  let failuresLeft = 2
  const net = installFetch({
    readCatalog(url) {
      assert.equal(url, 'https://ru.cheapvibecode.ru/v1/models')
      if (failuresLeft > 0) {
        failuresLeft -= 1
        throw connectTimeout()
      }
      return CATALOG
    },
  })
  const bundle = makeEditor({ models: [model('old')] })
  const { harness, webServer } = boot({
    editor: bundle,
    raw: { ...routeConfig('cheapvibecode'), providers: { retries: 2 } },
  })
  try {
    const result = await runCatalog(webServer, 'plan')
    assert.equal(result.json.ok, true, result.json.error)
    assert.deepEqual(readingUrls(net), Array(3).fill('https://ru.cheapvibecode.ru/v1/models'))
    assert.deepEqual([...result.json.added].sort(), ['m-a', 'm-b'])
  } finally {
    harness.dispose()
    net.restore()
  }
})

test('403 не повторяется: ровно один запрос к baseURL маршрута, запасной домен не вызывается', async () => {
  const net = installFetch()
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    net.calls.push({ url: String(url), init })
    if (String(url).endsWith('/models')) {
      return { ok: false, status: 403, json: async () => ({ error: { message: 'denied' } }), text: async () => 'denied' }
    }
    return { ok: true, status: 200, json: async () => ({}), text: async () => INSTALLER }
  }
  const bundle = makeEditor({ models: [model('old')] })
  const { harness, webServer } = boot({
    editor: bundle,
    raw: { ...routeConfig('cheapvibecode'), providers: { retries: 5 } },
  })
  try {
    const result = await runCatalog(webServer, 'plan')
    assert.equal(result.json.ok, false)
    assert.match(result.json.error, /HTTP 403/)
    assert.deepEqual(readingUrls(net), ['https://ru.cheapvibecode.ru/v1/models'], 'отказ авторизации не повторяется')
  } finally {
    harness.dispose()
    globalThis.fetch = original
    net.restore()
  }
})

test('POST /cvc/endpoint удалён (404) и не меняет baseURL маршрута; /state больше не несёт блоков домена', async () => {
  const net = installFetch()
  const bundle = makeEditor({ models: [model('old')] })
  const { harness, webServer } = boot({ editor: bundle, raw: routeConfig('cheapvibecode') })
  try {
    const before = await webServer.call({ path: '/state' })
    for (const removed of ['endpoint', 'lastBalance', 'lastModelRequest']) {
      assert.equal(removed in before.json, false, `поля ${removed} в /state нет`)
    }
    assert.deepEqual(Object.keys(before.json.features).sort(), ['balance', 'catalogSync', 'coefficients'])

    const switched = await webServer.call({
      method: 'POST',
      path: '/endpoint',
      headers: json,
      body: { baseURL: 'https://cheapvibecode.ru/v1' },
    })
    assert.equal(switched.status, 404, 'маршрут переключения домена удалён')
    assert.equal(bundle.llm.options.config.providers.cheapvibecode.baseURL, 'https://ru.cheapvibecode.ru/v1')
    assert.deepEqual(bundle.llm.options.config.providers.cheapvibecode.models, [model('old')], 'модели маршрута целы')

    const saved = await webServer.call({
      method: 'PUT',
      path: '/config',
      headers: json,
      body: {
        config: {
          ...before.json.config,
          features: { ...before.json.config.features, domainFallback: true },
          providers: { ...before.json.config.providers, endpoints: ['https://cheapvibecode.ru/v1'], modelFallback: true, retries: 2 },
        },
      },
    })
    assert.equal(saved.status, 200, JSON.stringify(saved.json))
    assert.equal('domainFallback' in saved.json.config.features, false, 'старый ключ не пишется в патч')
    assert.equal('endpoints' in saved.json.config.providers, false, 'список доменов не пишется в патч')
    assert.equal('modelFallback' in saved.json.config.providers, false)
    assert.equal(saved.json.config.providers.retries, 2, 'retries сохраняется')
  } finally {
    harness.dispose()
    net.restore()
  }
})

test('уровни установщика читаются строго из catalog.installerUrls, без зеркал на домены маршрута', async () => {
  const levelCalls = []
  const net = installFetch({
    readLevels: async () => {
      throw new Error('installer down')
    },
  })
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    net.calls.push({ url: String(url), init })
    if (String(url).includes('/idh')) {
      levelCalls.push(String(url))
      throw new Error('installer down')
    }
    return { ok: true, status: 200, json: async () => ({ data: CATALOG }), text: async () => '' }
  }
  const base = routeConfig('cheapvibecode')
  const bundle = makeEditor({ models: [model('old')] })
  bundle.llm.options.config.providers.cheapvibecode.baseURL = 'https://cheapvibecode.ru/v1'
  const { harness, webServer } = boot({
    editor: bundle,
    raw: {
      ...base,
      providers: { retries: 0 },
      catalog: { ...base.catalog, installerUrls: ['https://ru.cheapvibecode.ru/idhw', 'https://ru.cheapvibecode.ru/idhl'] },
    },
  })
  try {
    const result = await runCatalog(webServer, 'plan')
    assert.equal(result.json.ok, true, result.json.error)
    assert.equal(result.json.levelsSource, 'none')
    assert.deepEqual(levelCalls, [
      'https://ru.cheapvibecode.ru/idhw',
      'https://ru.cheapvibecode.ru/idhl',
    ], 'ровно адреса установщика, без подмешивания origin маршрута или endpoints')
  } finally {
    harness.dispose()
    globalThis.fetch = original
    net.restore()
  }
})

test('apply() не перехватывает globalThis.fetch ни при старте, ни при PUT /config, ни при dispose', async () => {
  const net = installFetch()
  const bootFetch = globalThis.fetch
  const base = routeConfig('cheapvibecode')
  const { harness, webServer } = boot({
    editor: makeEditor({ models: [model('old')] }),
    raw: {
      ...base,
      features: { domainFallback: true },
      providers: { modelFallback: true, endpoints: ['https://cheapvibecode.ru/v1'], retries: 1 },
    },
  })
  try {
    assert.equal(globalThis.fetch, bootFetch, 'обёртки модели нет при старте')
    const state = await webServer.call({ path: '/state' })
    assert.equal('domainFallback' in state.json.features, false)

    const saved = await webServer.call({
      method: 'PUT',
      path: '/config',
      headers: json,
      body: { config: { ...state.json.config, providers: { ...state.json.config.providers, modelFallback: true } } },
    })
    assert.equal(saved.status, 200, JSON.stringify(saved.json))
    assert.equal(globalThis.fetch, bootFetch, 'обёртки нет и после PUT /config')

    // Inference-запрос с сетевым сбоем идёт напрямую и не повторяется плагином.
    net.state.fail = connectTimeout()
    await assert.rejects(globalThis.fetch('https://ru.cheapvibecode.ru/v1/chat/completions', { method: 'POST', body: '{}' }))
    assert.deepEqual(net.calls.filter(({ url }) => url.endsWith('/chat/completions')).map(({ url }) => url), [
      'https://ru.cheapvibecode.ru/v1/chat/completions',
    ], 'ни смены домена, ни повтора чужого запроса')
    net.state.fail = null

    const custom = async () => 'custom'
    globalThis.fetch = custom
    harness.dispose()
    assert.equal(globalThis.fetch, custom, 'остановка плагина не трогает чужую подмену')
  } finally {
    harness.dispose()
    net.restore()
  }
})

test('баланс ходит только на baseURL маршрута, повторы остаются на нём, полей фолбэка в ответе и инструменте нет', async () => {
  const net = installFetch()
  const original = globalThis.fetch
  const balanceCalls = []
  let balanceFailuresLeft = 1
  globalThis.fetch = async (url, init) => {
    net.calls.push({ url: String(url), init })
    if (String(url).endsWith('/balance')) {
      balanceCalls.push(String(url))
      if (balanceFailuresLeft > 0) {
        balanceFailuresLeft -= 1
        return { ok: false, status: 503, json: async () => ({ error: { message: 'capacity' } }), text: async () => 'capacity' }
      }
      return { ok: true, status: 200, json: async () => ({ token_balance: 512 }), text: async () => '' }
    }
    return { ok: true, status: 200, json: async () => ({}), text: async () => '' }
  }
  const { harness, webServer, tools } = boot({
    raw: {
      features: { catalogSync: false, coefficients: false, balance: true },
      providers: { retries: 1, endpoints: ['https://cheapvibecode.ru/v1'], modelFallback: true },
    },
  })
  try {
    const balance = await webServer.call({ path: '/balance' })
    assert.equal(balance.status, 200)
    assert.equal(balance.json.providers[0].balanceUnits, 512)
    assert.deepEqual(balanceCalls, [
      'https://ru.cheapvibecode.ru/v1/balance',
      'https://ru.cheapvibecode.ru/v1/balance',
    ], '503 повторён на том же baseURL, запасной домен не вызывался')
    for (const removed of ['usedDomain', 'fallback', 'attempts', 'usedBaseURL', 'attemptDomains']) {
      assert.equal(removed in balance.json.providers[0], false, `поля ${removed} нет в строке баланса`)
    }
    const toolSpec = tools.specs.find((spec) => spec.name === 'cvc_balance')
    assert.ok(toolSpec !== undefined, 'инструмент cvc_balance зарегистрирован')
    assert.doesNotMatch(toolSpec.description, /fallback|domain/i)
    for (const removed of ['usedDomain', 'fallback', 'attempts']) {
      assert.equal(removed in toolSpec.output.schema.properties.providers.items.properties, false,
        `поля ${removed} нет в схеме cvc_balance`)
    }
    const after = await webServer.call({ path: '/state' })
    assert.equal('lastBalance' in after.json, false)
    assert.equal('lastModelRequest' in after.json, false)
  } finally {
    harness.dispose()
    globalThis.fetch = original
    net.restore()
  }
})
