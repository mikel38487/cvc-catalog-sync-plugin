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
 * Часть тестов не вызывает `harness.dispose()`, а `apply()` теперь ставит обёртку
 * на `globalThis.fetch` при включённом `providers.modelFallback` (умолчание).
 * Без снятия она осталась бы на глобальном объекте до конца файла и перехватывала
 * бы чужие запросы, поэтому каждый стенд снимается после теста. Повторный
 * `dispose()` безопасен: список эффектов к тому моменту уже пуст.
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

// ------------------------------------------------------- фолбэк по доменам CVC

/** Ошибка подключения, какую undici отдаёт на таймаут соединения. */
function connectTimeout() {
  const cause = new Error('Connect Timeout Error (attempted address: ru.cheapvibecode.ru:443) (UND_ERR_CONNECT_TIMEOUT)')
  cause.code = 'UND_ERR_CONNECT_TIMEOUT'
  const error = new TypeError('fetch failed')
  error.name = 'TimeoutError'
  error.cause = cause
  return error
}

test('ru-домен не ответил — каталог читается с запасного домена, отчёт в ответе', async () => {
  const net = installFetch({
    readCatalog(url) {
      if (url.startsWith('https://ru.cheapvibecode.ru')) throw connectTimeout()
      return CATALOG
    },
  })
  const bundle = makeEditor({ models: [model('old')] })
  const { harness, webServer } = boot({ editor: bundle, raw: routeConfig('cheapvibecode') })
  try {
    const result = await runCatalog(webServer, 'plan')
    assert.equal(result.status, 200)
    assert.equal(result.json.ok, true, result.json.error)
    assert.equal(result.json.endpointDomain, 'cheapvibecode.ru')
    assert.equal(result.json.endpointFallback, true)
    assert.equal(result.json.endpointAttempts, 2)
    assert.deepEqual(readingUrls(net), [
      'https://ru.cheapvibecode.ru/v1/models',
      'https://cheapvibecode.ru/v1/models',
    ], 'второй запрос ушёл на запасной домен')
    assert.deepEqual([...result.json.added].sort(), ['m-a', 'm-b'])
  } finally {
    harness.dispose()
    net.restore()
  }
})

test('оба домена легли — ошибка прогона несёт число попыток', async () => {
  const net = installFetch({ readCatalog: () => { throw connectTimeout() } })
  const bundle = makeEditor({ models: [model('old')] })
  const { harness, webServer } = boot({
    editor: bundle,
    raw: { ...routeConfig('cheapvibecode'), providers: { retries: 1 } },
  })
  try {
    const result = await runCatalog(webServer, 'plan')
    assert.equal(result.json.ok, false)
    assert.match(result.json.error, /timed out/, 'текст ошибки последней попытки')
    assert.equal(result.json.endpointAttempts, 2, 'бюджет — 1 + retries')
    assert.equal(result.json.endpointDomain, '')
    assert.equal(result.json.endpointFallback, false)
    assert.deepEqual(readingUrls(net), [
      'https://ru.cheapvibecode.ru/v1/models',
      'https://cheapvibecode.ru/v1/models',
    ])
  } finally {
    harness.dispose()
    net.restore()
  }
})

test('403 не повторяется на запасном домене: ключ не годится нигде', async () => {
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
  const { harness, webServer } = boot({ editor: bundle, raw: routeConfig('cheapvibecode') })
  try {
    const result = await runCatalog(webServer, 'plan')
    assert.equal(result.json.ok, false)
    assert.match(result.json.error, /HTTP 403/)
    assert.equal(result.json.endpointAttempts, 1, 'отказ авторизации не повторяется')
    assert.equal(result.json.endpointDomain, '')
    assert.equal(readingUrls(net).length, 1, 'запасной домен не дёргался')
  } finally {
    harness.dispose()
    globalThis.fetch = original
    net.restore()
  }
})

test('POST /cvc/endpoint переключает домен маршрута и сбрасывает кэш каталога', async () => {
  const net = installFetch()
  const bundle = makeEditor({ models: [model('old')] })
  const { harness, webServer } = boot({ editor: bundle, raw: routeConfig('cheapvibecode') })
  try {
    const before = await webServer.call({ path: '/state' })
    assert.equal(before.json.endpoint.currentBaseURL, 'https://ru.cheapvibecode.ru/v1')
    assert.deepEqual(before.json.endpoint.endpoints, ['https://ru.cheapvibecode.ru/v1', 'https://cheapvibecode.ru/v1'])
    assert.equal(before.json.endpoint.retries, 5)
    assert.equal(before.json.lastBalance, null)
    assert.equal(before.json.lastModelRequest, null)

    const switched = await webServer.call({
      method: 'POST',
      path: '/endpoint',
      headers: json,
      body: { baseURL: 'https://cheapvibecode.ru/v1' },
    })
    assert.equal(switched.status, 200, JSON.stringify(switched.json))
    assert.equal(switched.json.endpoint.currentBaseURL, 'https://cheapvibecode.ru/v1')
    assert.equal(bundle.llm.options.config.providers.cheapvibecode.baseURL, 'https://cheapvibecode.ru/v1')
    assert.deepEqual(bundle.llm.options.config.providers.cheapvibecode.models, [model('old')], 'модели маршрута целы')

    // Кэш сброшен: следующий прогон идёт на новый домен.
    net.calls.length = 0
    const result = await runCatalog(webServer, 'plan')
    assert.equal(result.json.ok, true, result.json.error)
    assert.deepEqual(readingUrls(net), ['https://cheapvibecode.ru/v1/models'])
    assert.equal(result.json.endpointDomain, 'cheapvibecode.ru')
    assert.equal(result.json.endpointFallback, false, 'адрес маршрута и есть первый кандидат')

    const refused = await webServer.call({
      method: 'POST', path: '/endpoint', headers: json, body: { baseURL: 'https://evil.example/v1' },
    })
    assert.equal(refused.status, 400)
    assert.equal(bundle.llm.options.config.providers.cheapvibecode.baseURL, 'https://cheapvibecode.ru/v1')
  } finally {
    harness.dispose()
    net.restore()
  }
})

test('domainFallback=false: каталог не уходит на запасной домен, повторяя только текущий', async () => {
  const net = installFetch({
    readCatalog(url) {
      if (url.startsWith('https://ru.cheapvibecode.ru')) throw connectTimeout()
      return CATALOG
    },
  })
  const bundle = makeEditor({ models: [model('old')] })
  const base = routeConfig('cheapvibecode')
  const { harness, webServer } = boot({
    editor: bundle,
    raw: {
      ...base,
      features: { ...base.features, domainFallback: false },
      providers: { retries: 1 },
    },
  })
  try {
    const result = await runCatalog(webServer, 'plan')
    assert.equal(result.json.ok, false)
    assert.match(result.json.error, /timed out/)
    assert.equal(result.json.endpointAttempts, 2, 'retries остаются на текущем адресе')
    assert.equal(result.json.endpointFallback, false)
    assert.equal(result.json.endpointDomain, '')
    assert.deepEqual(readingUrls(net), [
      'https://ru.cheapvibecode.ru/v1/models',
      'https://ru.cheapvibecode.ru/v1/models',
    ])
  } finally {
    harness.dispose()
    net.restore()
  }
})

test('domainFallback=false: уровни не зеркалятся на запасной домен', async () => {
  const net = installFetch({
    readLevels: async () => {
      throw new Error('installer down')
    },
  })
  const base = routeConfig('cheapvibecode')
  const bundle = makeEditor({ models: [model('old')] })
  bundle.llm.options.config.providers.cheapvibecode.baseURL = 'https://cheapvibecode.ru/v1'
  const { harness, webServer } = boot({
    editor: bundle,
    raw: {
      ...base,
      features: { ...base.features, domainFallback: false },
      providers: { retries: 0 },
    },
  })
  try {
    const result = await runCatalog(webServer, 'plan')
    assert.equal(result.json.ok, true, result.json.error)
    assert.equal(result.json.levelsSource, 'none')
    const levelCalls = net.calls.map(({ url }) => url).filter((url) => url.includes('/idh'))
    assert.deepEqual(levelCalls, [
      'https://cheapvibecode.ru/idhw',
      'https://cheapvibecode.ru/idhl',
    ])
  } finally {
    harness.dispose()
    net.restore()
  }
})

test('domainFallback переключается через PUT /cvc/config без перезапуска и управляет обёрткой модели', async () => {
  const net = installFetch({
    readCatalog(url) {
      if (url.startsWith('https://ru.cheapvibecode.ru')) throw connectTimeout()
      return CATALOG
    },
  })
  const bootFetch = globalThis.fetch
  const base = routeConfig('cheapvibecode')
  const { harness, webServer } = boot({
    editor: makeEditor({ models: [model('old')] }),
    raw: {
      ...base,
      features: { ...base.features, domainFallback: true },
      providers: { modelFallback: true, retries: 1 },
    },
  })
  try {
    assert.notEqual(globalThis.fetch, bootFetch, 'обёртка модели поставлена при двух включённых флагах')
    const state = (await webServer.call({ path: '/state' })).json
    assert.equal(state.features.domainFallback, true)

    const off = structuredClone(state.config)
    off.features.domainFallback = false
    const savedOff = await webServer.call({ method: 'PUT', path: '/config', headers: json, body: { config: off } })
    assert.equal(savedOff.status, 200, JSON.stringify(savedOff.json))
    assert.equal(savedOff.json.features.domainFallback, false)
    assert.equal(globalThis.fetch, bootFetch, 'выключение фолбэка снимает обёртку модели')

    const offRun = await runCatalog(webServer, 'plan')
    assert.equal(offRun.json.ok, false)
    assert.equal(offRun.json.endpointAttempts, 2)
    assert.equal(offRun.json.endpointFallback, false)
    assert.deepEqual(readingUrls(net), [
      'https://ru.cheapvibecode.ru/v1/models',
      'https://ru.cheapvibecode.ru/v1/models',
    ])

    const on = structuredClone(savedOff.json.config)
    on.features.domainFallback = true
    const savedOn = await webServer.call({ method: 'PUT', path: '/config', headers: json, body: { config: on } })
    assert.equal(savedOn.status, 200, JSON.stringify(savedOn.json))
    assert.notEqual(globalThis.fetch, bootFetch, 'включение фолбэка снова ставит обёртку модели')

    const onRun = await runCatalog(webServer, 'plan')
    assert.equal(onRun.json.ok, true, onRun.json.error)
    assert.equal(onRun.json.endpointAttempts, 2)
    assert.equal(onRun.json.endpointFallback, true)
    assert.deepEqual(readingUrls(net), [
      'https://ru.cheapvibecode.ru/v1/models',
      'https://ru.cheapvibecode.ru/v1/models',
      'https://ru.cheapvibecode.ru/v1/models',
      'https://cheapvibecode.ru/v1/models',
    ])
  } finally {
    harness.dispose()
    net.restore()
  }
})

test('переключатель modelFallback ставит и снимает обёртку fetch без перезапуска', async () => {
  const net = installFetch()
  const bootFetch = globalThis.fetch
  const { harness, webServer } = boot({ raw: { ...routeConfig('cheapvibecode'), providers: { modelFallback: true } } })
  try {
    assert.notEqual(globalThis.fetch, bootFetch, 'обёртка поставлена при включённом флаге')

    // Каталог по-прежнему читается: обёртка пропускает не-inference запросы.
    const result = await runCatalog(webServer, 'plan')
    assert.equal(result.json.ok, true, result.json.error)
    assert.deepEqual(readingUrls(net), ['https://ru.cheapvibecode.ru/v1/models'])

    const state = await webServer.call({ path: '/state' })
    assert.equal(state.json.config.providers.modelFallback, true)

    // Выключение флага снимает обёртку без перезапуска плагина.
    await webServer.call({
      method: 'PUT',
      path: '/config',
      headers: json,
      body: {
        config: {
          ...state.json.config,
          providers: { ...state.json.config.providers, modelFallback: false },
        },
      },
    })
    assert.equal(globalThis.fetch, bootFetch, 'обёртка снята после выключения флага')
  } finally {
    harness.dispose()
    assert.equal(globalThis.fetch, bootFetch, 'остановка плагина снимает обёртку')
    net.restore()
  }
})

test('выключенный modelFallback не ставит обёртку вовсе', async () => {
  const net = installFetch()
  const bootFetch = globalThis.fetch
  const { harness, webServer } = boot({ raw: { ...routeConfig('cheapvibecode'), providers: { modelFallback: false } } })
  try {
    assert.equal(globalThis.fetch, bootFetch, 'обёртки нет')
    const state = await webServer.call({ path: '/state' })
    assert.equal(state.json.lastModelRequest, null)
  } finally {
    harness.dispose()
    net.restore()
  }
})

test('GET /cvc/state отдаёт lastBalance и lastModelRequest после реальных запросов', async () => {
  const net = installFetch()
  const original = globalThis.fetch
  const modelCalls = []
  globalThis.fetch = async (url, init) => {
    const href = String(url)
    net.calls.push({ url: href, init })
    if (href.endsWith('/models')) return { ok: true, status: 200, json: async () => ({ data: CATALOG }), text: async () => '' }
    if (href.endsWith('/balance')) return { ok: true, status: 200, json: async () => ({ token_balance: 512 }), text: async () => '' }
    if (href.endsWith('/chat/completions')) {
      modelCalls.push(href)
      if (href.startsWith('https://ru.cheapvibecode.ru')) throw connectTimeout()
      return { ok: true, status: 200, json: async () => ({}), text: async () => '' }
    }
    return { ok: true, status: 200, json: async () => ({}), text: async () => INSTALLER }
  }
  const { harness, webServer } = boot({
    raw: {
      features: { catalogSync: true, coefficients: false, balance: true },
      catalog: { autoSync: false },
      providers: { modelFallback: true },
    },
  })
  try {
    const empty = await webServer.call({ path: '/state' })
    assert.equal(empty.json.lastBalance, null, 'до замера данных нет')
    assert.equal(empty.json.lastModelRequest, null)

    const balance = await webServer.call({ path: '/balance' })
    assert.equal(balance.status, 200)
    assert.equal(balance.json.providers[0].balanceUnits, 512)
    assert.equal(balance.json.providers[0].usedDomain, 'ru.cheapvibecode.ru')

    // Запрос к модели: ru-домен не отвечает, обёртка уходит на запасной.
    const answer = await globalThis.fetch('https://ru.cheapvibecode.ru/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: 'm-a' }),
      headers: { authorization: `Bearer ${SECRET}` },
    })
    assert.equal(answer.status, 200)
    assert.deepEqual(modelCalls, [
      'https://ru.cheapvibecode.ru/v1/chat/completions',
      'https://cheapvibecode.ru/v1/chat/completions',
    ])

    const after = await webServer.call({ path: '/state' })
    assert.equal(after.json.lastBalance.providers[0].usedDomain, 'ru.cheapvibecode.ru')
    assert.equal(after.json.lastBalance.providers[0].balanceUnits, 512)
    assert.deepEqual(Object.keys(after.json.lastBalance.providers[0]).sort(), [
      'attempts', 'balanceError', 'balanceUnits', 'displayName', 'fallback', 'provider', 'usedDomain',
    ])
    const model = after.json.lastModelRequest
    assert.equal(model.ok, true)
    assert.equal(model.configuredDomain, 'ru.cheapvibecode.ru')
    assert.equal(model.usedDomain, 'cheapvibecode.ru')
    assert.equal(model.fallback, true)
    assert.equal(model.attempts.length, 2)
    assert.equal(JSON.stringify(after.json).includes(SECRET), false, 'ключа в состоянии нет')
  } finally {
    harness.dispose()
    globalThis.fetch = original
    net.restore()
  }
})

test('обёртка модели не выбирает первый CVC-маршрут при неоднозначности', async () => {
  const original = globalThis.fetch
  const modelCalls = []
  globalThis.fetch = async (url) => {
    const href = String(url)
    if (href.endsWith('/chat/completions')) {
      modelCalls.push(href)
      throw connectTimeout()
    }
    return { ok: true, status: 200, json: async () => ({}), text: async () => '' }
  }
  const bundle = makeEditor({ models: [model('m-a')] })
  bundle.llm.options.config.providers.second = {
    ...bundle.llm.options.config.providers.cheapvibecode,
    baseURL: 'https://cheapvibecode.ru/v1',
    models: [],
  }
  const { harness, webServer } = boot({
    editor: bundle,
    raw: { ...routeConfig(''), providers: { modelFallback: true } },
  })
  try {
    await assert.rejects(
      globalThis.fetch('https://ru.cheapvibecode.ru/v1/chat/completions', { method: 'POST', body: '{}' }),
      (error) => error?.cause?.code === 'UND_ERR_CONNECT_TIMEOUT',
    )
    assert.deepEqual(modelCalls, ['https://ru.cheapvibecode.ru/v1/chat/completions'], 'запасной домен не выбран наугад')
    const state = await webServer.call({ path: '/state' })
    assert.equal(state.json.lastModelRequest, null)
  } finally {
    harness.dispose()
    globalThis.fetch = original
  }
})
