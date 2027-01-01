/**
 * Состояние и запись конфига: слои строки, сброс к умолчаниям, сборка
 * `GET /cvc/state` и реестр последнего прогона.
 *
 * Запуск: node --test test/state.test.mjs
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'

import z from '@deepseek-ai/schemastery'

import { DEFAULTS, normalizeConfig } from '../lib/config.js'
import { CVC_PREFIX, createRouter } from '../lib/http.js'
import {
  buildState,
  createStateStore,
  findEditableEntry,
  installStateRoutes,
  readLayers,
  rowMatches,
  writeConfig,
} from '../lib/state.js'

const ROW = 'cvc-catalog-sync'

/** Поддельный configEditor. */
function makeEditor({ entries = [], layers = [], documentPath = 'C:/tmp/cordis.patch.yml' } = {}) {
  const editor = {
    documentPath,
    entries: () => entries,
    configuration: () => layers,
    edits: [],
    async edit(entry, change) {
      const layer = layers.find((item) => item.entry === entry)
      const next = change(entry.options.config, layer?.inherited ?? {})
      entry.options.config = next
      editor.edits.push(next)
      return JSON.stringify(next)
    },
  }
  return editor
}

/** Контекст с сервисом по имени. */
function makeCtx(services = {}) {
  return { get: (name) => services[name] }
}

/** Запрос / ответ для вызова маршрута напрямую. */
function callRoute(router, { method = 'GET', path, headers = {}, body } = {}) {
  const req = new EventEmitter()
  req.method = method
  req.url = `${CVC_PREFIX}${path}`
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
    },
    end(chunk) { this.captured.body = chunk ?? ''; this.captured.writableEnded = true },
  }
  return router.handle(req, res).then(() => {
    let json = null
    try {
      json = JSON.parse(res.captured.body)
    } catch {
      json = null
    }
    return { ...res.captured, json }
  })
}

test('rowMatches понимает group-префикс', () => {
  assert.equal(rowMatches('cvc-catalog-sync', ROW), true)
  assert.equal(rowMatches('include:cvc-catalog-sync', ROW), true)
  assert.equal(rowMatches('other', ROW), false)
})

test('readLayers отдаёт override, inherited и путь патча', () => {
  const row = { options: { id: ROW, config: { features: { balance: false } } } }
  const ctx = makeCtx({
    configEditor: makeEditor({
      entries: [row],
      layers: [{ entry: row, inherited: { features: { catalogSync: true } }, override: { features: { balance: false } } }],
    }),
  })
  const layers = readLayers(ctx, ROW)
  assert.equal(layers.active, true)
  assert.equal(layers.entry, row)
  assert.deepEqual(layers.inherited, { features: { catalogSync: true } })
  assert.deepEqual(layers.override, { features: { balance: false } })
  assert.equal(layers.documentPath, 'C:/tmp/cordis.patch.yml')
})

test('readLayers без сервиса и без строки безопасен', () => {
  const empty = readLayers({}, ROW)
  assert.equal(empty.active, false)
  assert.deepEqual(empty.inherited, {})
  const missing = readLayers(makeCtx({ configEditor: makeEditor({ entries: [] }) }), ROW)
  assert.equal(missing.active, false)
  const throwing = readLayers(makeCtx({ configEditor: { configuration: () => { throw new Error('x') } } }), ROW)
  assert.equal(throwing.active, false)
})

test('findEditableEntry находит строку по id и group-префиксу', () => {
  const nested = { options: { id: `include:${ROW}` } }
  assert.equal(findEditableEntry(makeCtx({ configEditor: makeEditor({ entries: [nested] }) }), ROW), nested)
  assert.equal(findEditableEntry(makeCtx({}), ROW), undefined)
})

test('writeConfig передаёт нормализованный конфиг в configEditor', async () => {
  const row = { options: { id: ROW, config: {} } }
  const editor = makeEditor({ entries: [row], layers: [{ entry: row, inherited: {}, override: {} }] })
  const ctx = makeCtx({ configEditor: editor })
  const next = normalizeConfig({ features: { catalogSync: false } })
  await writeConfig(ctx, ROW, next)
  assert.equal(editor.edits.length, 1)
  assert.equal(editor.edits[0].features.catalogSync, false)
})

test('writeConfig при равенстве умолчаниям возвращает inherited', async () => {
  const inherited = { features: { balance: true } }
  const row = { options: { id: ROW, config: {} } }
  const editor = makeEditor({ entries: [row], layers: [{ entry: row, inherited, override: {} }] })
  await writeConfig(makeCtx({ configEditor: editor }), ROW, normalizeConfig({}))
  assert.deepEqual(editor.edits[0], inherited)
})

test('writeConfig без configEditor и без строки бросает 409-совместимую ошибку', async () => {
  await assert.rejects(writeConfig(makeCtx({}), ROW, normalizeConfig({})), (error) => error.status === 409)
  const editor = makeEditor({ entries: [] })
  await assert.rejects(
    writeConfig(makeCtx({ configEditor: editor }), ROW, normalizeConfig({})),
    (error) => error.status === 409 && /not active/.test(error.message),
  )
})

test('buildState складывает конфиг, форму и прогон', () => {
  const store = createStateStore({ now: () => 'now' })
  store.setLastRun({ ok: true, nextModels: 3 })
  const state = buildState({
    version: '2.0.0',
    rowId: ROW,
    config: normalizeConfig({}),
    store,
    layers: { entry: undefined, inherited: {}, override: {}, active: false, documentPath: 'p' },
  })
  assert.deepEqual(state.features, DEFAULTS.features)
  assert.equal(state.configShape, 'v2')
  assert.equal(state.version, '2.0.0')
  assert.equal(state.patchPath, 'p')
  assert.deepEqual(state.lastRun, { ok: true, nextModels: 3 })
  assert.equal(state.status.at, 'now')
  for (const removed of ['endpoint', 'lastBalance', 'lastModelRequest']) {
    assert.equal(removed in state, false, `поля ${removed} в состоянии нет`)
  }
  assert.equal(state.onboarding, null)
})

test('buildState пропускает удалённые блоки домена и передаёт onboarding', () => {
  const endpoint = { provider: 'cheapvibecode', currentBaseURL: 'https://cheapvibecode.ru/v1', endpoints: ['https://cheapvibecode.ru/v1'], retries: 5 }
  const lastBalance = { fetchedAt: '2026-12-16T10:00:00.000Z', providers: [{ provider: 'cheapvibecode', usedDomain: 'cheapvibecode.ru' }] }
  const lastModelRequest = { at: '2026-12-16T10:05:00.000Z', usedDomain: 'cheapvibecode.ru', fallback: true, ok: true, attempts: [] }
  const onboarding = { routeConfigured: true, provider: 'cheapvibecode', baseURL: 'https://ru.cheapvibecode.ru/v1' }
  const state = buildState({
    version: '2.0.0',
    rowId: ROW,
    config: normalizeConfig({}),
    store: createStateStore(),
    layers: { inherited: {}, override: {}, active: true, documentPath: 'p' },
    endpoint,
    lastBalance,
    lastModelRequest,
    onboarding,
  })
  for (const removed of ['endpoint', 'lastBalance', 'lastModelRequest']) {
    assert.equal(removed in state, false, `лишний вход не протекает в состояние: ${removed}`)
  }
  assert.deepEqual(state.onboarding, onboarding)
})

test('buildState отмечает legacy-патч', () => {
  const state = buildState({
    version: '2.0.0',
    rowId: ROW,
    config: normalizeConfig({}),
    store: createStateStore(),
    layers: { inherited: { entryId: 'llm-pi-ai' }, override: {}, active: true, documentPath: 'p' },
  })
  assert.equal(state.configShape, 'legacy')
})

test('маршруты /state и /config регистрируются и снимаются (без /endpoint)', async () => {
  const router = createRouter()
  const row = { options: { id: ROW, config: {} } }
  const editor = makeEditor({ entries: [row], layers: [{ entry: row, inherited: {}, override: {} }] })
  const dispose = installStateRoutes(router, {
    ctx: makeCtx({ configEditor: editor }),
    rowId: ROW,
    version: '2.0.0',
    readConfig: () => normalizeConfig({}),
    store: createStateStore(),
  })
  assert.deepEqual(router.paths(), ['config', 'state'])
  assert.equal((await callRoute(router, { path: '/state' })).status, 200)
  dispose()
  assert.deepEqual(router.paths(), [])
})

test('PUT /config возвращает фактический конфиг после reset', async () => {
  const router = createRouter()
  const row = { options: { id: ROW, config: { catalog: { autoSync: true } } } }
  const inherited = { autoSync: false, intervalHours: 3 }
  const editor = makeEditor({ entries: [row], layers: [{ entry: row, inherited, override: row.options.config }] })
  installStateRoutes(router, {
    ctx: makeCtx({ configEditor: editor }),
    rowId: ROW,
    version: '2.0.0',
    readConfig: () => normalizeConfig(row.options.config),
    store: createStateStore(),
  })
  const answer = await callRoute(router, {
    method: 'PUT', path: '/config', headers: { 'content-type': 'application/json' }, body: { config: {} },
  })
  assert.equal(answer.status, 200)
  assert.equal(answer.json.config.catalog.autoSync, false)
  assert.equal(answer.json.config.catalog.intervalHours, 3)
})

test('PUT /config возвращает свежий configShape и не отдаёт удалённые блоки', async () => {
  const harness = routeHarness()
  const answer = await callRoute(harness.router, {
    method: 'PUT',
    path: '/config',
    headers: { 'content-type': 'application/json' },
    body: { config: { providers: { retries: 2 } } },
  })
  assert.equal(answer.status, 200)
  assert.equal(answer.json.config.providers.retries, 2)
  assert.equal(answer.json.configShape, 'v2')
  for (const removed of ['endpoint', 'lastBalance', 'lastModelRequest']) {
    assert.equal(removed in answer.json, false, `поля ${removed} в ответе PUT нет`)
  }
  harness.dispose()
})

test('configShape в ответе PUT отражает фактическую форму строки после записи', async () => {
  const router = createRouter()
  const row = { options: { id: ROW, config: { intervalHours: 3 } } }
  const editor = makeEditor({ entries: [row], layers: [{ entry: row, inherited: {}, override: row.options.config }] })
  installStateRoutes(router, {
    ctx: makeCtx({ configEditor: editor }),
    rowId: ROW,
    version: '2.0.0',
    readConfig: () => normalizeConfig(row.options.config),
    store: createStateStore(),
  })
  const before = await callRoute(router, { path: '/state' })
  assert.equal(before.json.configShape, 'legacy', 'плоская строка 1.x помечена до записи')

  const answer = await callRoute(router, {
    method: 'PUT', path: '/config', headers: { 'content-type': 'application/json' }, body: { config: { intervalHours: 5 } },
  })
  assert.equal(answer.status, 200)
  // Сохранение через форму переводит строку на группы 2.x — подсказка про 1.x
  // обязана исчезнуть, иначе страница врала бы про форму патча.
  assert.equal(answer.json.configShape, 'v2')
  assert.equal(answer.json.config.catalog.intervalHours, 5)
  const after = await callRoute(router, { path: '/state' })
  assert.equal(after.json.configShape, 'v2')
})

test('старый обработчик /config не пишет после перезагрузки до callback редактора', async () => {
  const router = createRouter()
  const row = { options: { id: ROW, config: {} } }
  const editor = makeEditor({ entries: [row] })
  const edit = editor.edit.bind(editor)
  editor.edit = (entry, change) => {
    dispose()
    return edit(entry, change)
  }
  const dispose = installStateRoutes(router, {
    ctx: makeCtx({ configEditor: editor }), rowId: ROW, version: '2.0.0',
    readConfig: () => normalizeConfig(row.options.config), store: createStateStore(),
  })
  const answer = await callRoute(router, {
    method: 'PUT', path: '/config', headers: { 'content-type': 'application/json' }, body: { autoSync: false },
  })
  assert.equal(answer.status, 409)
  assert.match(answer.json.error, /reloaded/)
  assert.deepEqual(editor.edits, [])
})

test('PUT /config принимает конфиг и без обёртки {config}', async () => {
  const router = createRouter()
  const row = { options: { id: ROW, config: {} } }
  const editor = makeEditor({ entries: [row], layers: [{ entry: row, inherited: {}, override: {} }] })
  installStateRoutes(router, {
    ctx: makeCtx({ configEditor: editor }),
    rowId: ROW,
    version: '2.0.0',
    readConfig: () => normalizeConfig(row.options.config),
    store: createStateStore(),
  })
  const answer = await callRoute(router, {
    method: 'PUT',
    path: '/config',
    headers: { 'content-type': 'application/json' },
    body: { balance: { refreshSeconds: 30 } },
  })
  assert.equal(answer.status, 200)
  assert.equal(answer.json.config.balance.refreshSeconds, 30)
})

/** Ссылка на схему, чтобы z не был неиспользующим в этом файле. */
void z

// -------------------------------------------- удалённый маршрут переключения домена

const PLAIN = 'https://cheapvibecode.ru/v1'
const RU = 'https://ru.cheapvibecode.ru/v1'

/** Строка маршрутов провайдеров: как её держит профильный патч. */
function llmRow(profiles) {
  return { options: { id: 'llm-pi-ai', config: { providers: profiles } } }
}

/** Профиль маршрута CheapVibeCode с моделями и собственным именем ключа. */
function cvcProfile(baseURL = RU) {
  return {
    displayName: 'CheapVibeCode',
    baseURL,
    apiKeyEnv: 'CVC_DEEPSEEK_API_KEY',
    models: [{ id: 'm-a', name: 'Model A' }],
  }
}

/** Стенд со строкой llm-pi-ai и плагина: для проверки PUT /config и /endpoint. */
function routeHarness(options = {}) {
  const router = createRouter()
  const llm = options.llm ?? llmRow(options.profiles ?? { cheapvibecode: cvcProfile(), other: { baseURL: 'https://other.example/v1', models: [] } })
  const pluginRow = { options: { id: ROW, config: options.config ?? {} } }
  const entries = options.entries ?? [pluginRow, llm]
  const editor = makeEditor({ entries, layers: entries.map((entry) => ({ entry, inherited: {}, override: {} })) })
  const dispose = installStateRoutes(router, {
    ctx: makeCtx({ configEditor: editor }),
    rowId: ROW,
    version: '2.0.0',
    readConfig: () => normalizeConfig(options.config ?? pluginRow.options.config),
    store: createStateStore(),
  })
  return { router, editor, llm, pluginRow, dispose }
}

test('POST /endpoint удалён: 404, поля маршрута не тронуты', async () => {
  const harness = routeHarness()
  const answer = await callRoute(harness.router, {
    method: 'POST',
    path: '/endpoint',
    headers: { 'content-type': 'application/json' },
    body: { baseURL: PLAIN },
  })
  assert.equal(answer.status, 404)
  assert.deepEqual(harness.editor.edits, [], 'ничего не записано')
  assert.equal(harness.llm.options.config.providers.cheapvibecode.baseURL, RU)
  harness.dispose()
})

test('GET /state не содержит блоков фолбэка', async () => {
  const harness = routeHarness()
  const answer = await callRoute(harness.router, { path: '/state' })
  assert.equal(answer.status, 200)
  for (const removed of ['endpoint', 'lastBalance', 'lastModelRequest']) {
    assert.equal(removed in answer.json, false, `поля ${removed} в /state нет`)
  }
  assert.deepEqual(Object.keys(answer.json.features).sort(), ['balance', 'catalogSync', 'coefficients'])
  harness.dispose()
})

test('PUT /config вычищает устаревшие ключи фолбэка и сохраняет retries', async () => {
  const harness = routeHarness()
  const answer = await callRoute(harness.router, {
    method: 'PUT',
    path: '/config',
    headers: { 'content-type': 'application/json' },
    body: {
      config: {
        features: { domainFallback: true },
        providers: { endpoints: ['https://cheapvibecode.ru/v1'], modelFallback: true, retries: 2 },
      },
    },
  })
  assert.equal(answer.status, 200, JSON.stringify(answer.json))
  assert.equal('domainFallback' in answer.json.config.features, false)
  assert.equal('endpoints' in answer.json.config.providers, false)
  assert.equal('modelFallback' in answer.json.config.providers, false)
  assert.equal(answer.json.config.providers.retries, 2)
  for (const removed of ['endpoint', 'lastBalance', 'lastModelRequest']) {
    assert.equal(removed in answer.json, false)
  }
  assert.equal(answer.json.configShape, 'v2')
  assert.equal(harness.editor.edits.length, 1)
  harness.dispose()
})
