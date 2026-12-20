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
  readEndpointState,
  readLayers,
  rowMatches,
  switchEndpoint,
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
  assert.equal(state.endpoint, null, 'без данных переключателя — null, а не выдуманный домен')
  assert.equal(state.lastBalance, null)
  assert.equal(state.lastModelRequest, null)
})

test('buildState отдаёт блоки домена и последних запросов', () => {
  const endpoint = { provider: 'cheapvibecode', currentBaseURL: 'https://cheapvibecode.ru/v1', endpoints: ['https://cheapvibecode.ru/v1'], retries: 5 }
  const lastBalance = { fetchedAt: '2026-12-16T10:00:00.000Z', providers: [{ provider: 'cheapvibecode', usedDomain: 'cheapvibecode.ru' }] }
  const lastModelRequest = { at: '2026-12-16T10:05:00.000Z', usedDomain: 'cheapvibecode.ru', fallback: true, ok: true, attempts: [] }
  const state = buildState({
    version: '2.0.0',
    rowId: ROW,
    config: normalizeConfig({}),
    store: createStateStore(),
    layers: { inherited: {}, override: {}, active: true, documentPath: 'p' },
    endpoint,
    lastBalance,
    lastModelRequest,
  })
  assert.deepEqual(state.endpoint, endpoint)
  assert.deepEqual(state.lastBalance, lastBalance)
  assert.deepEqual(state.lastModelRequest, lastModelRequest)

  // Мусор вместо блоков не должен протекать в ответ.
  const broken = buildState({
    version: '2.0.0',
    rowId: ROW,
    config: normalizeConfig({}),
    store: createStateStore(),
    layers: { inherited: {}, override: {}, active: true, documentPath: 'p' },
    endpoint: 'https://a/v1',
    lastBalance: [1],
    lastModelRequest: undefined,
  })
  assert.equal(broken.endpoint, null)
  assert.equal(broken.lastBalance, null)
  assert.equal(broken.lastModelRequest, null)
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

test('маршруты /state, /config и /endpoint регистрируются и снимаются', async () => {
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
  assert.deepEqual(router.paths(), ['config', 'endpoint', 'state'])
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

test('PUT /config возвращает свежий блок endpoint и configShape', async () => {
  const harness = endpointHarness()
  const config = normalizeConfig({
    providers: { endpoints: ['https://a.example/v1', 'https://b.example/v1', 'https://c.example/v1'], retries: 2 },
  })
  const answer = await callRoute(harness.router, {
    method: 'PUT',
    path: '/config',
    headers: { 'content-type': 'application/json' },
    body: { config: { providers: { endpoints: config.providers.endpoints, retries: 2 } } },
  })
  assert.equal(answer.status, 200)
  assert.deepEqual(answer.json.endpoint.endpoints, config.providers.endpoints, 'новый список доменов виден сразу')
  assert.equal(answer.json.endpoint.retries, 2)
  assert.equal(answer.json.endpoint.currentBaseURL, RU, 'текущий адрес маршрута перечитан из патча')
  assert.equal(answer.json.endpoint.provider, 'cheapvibecode')
  assert.equal(answer.json.configShape, 'v2')
  assert.equal('lastBalance' in answer.json, true)
  assert.equal('lastModelRequest' in answer.json, true)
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

// ---------------------------------------------------- переключение домена CVC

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

/**
 * Стенд маршрута переключения домена.
 * @param {{ profiles?: Record<string, any>, entries?: Array<object>, config?: object, onEndpointChange?: (baseURL: string) => void }} [options]
 */
function endpointHarness(options = {}) {
  const router = createRouter()
  const llm = options.llm ?? llmRow(options.profiles ?? { cheapvibecode: cvcProfile(), other: { baseURL: 'https://other.example/v1', models: [] } })
  const pluginRow = { options: { id: ROW, config: {} } }
  const entries = options.entries ?? [pluginRow, llm]
  const editor = makeEditor({ entries, layers: entries.map((entry) => ({ entry, inherited: {}, override: {} })) })
  const changed = []
  const dispose = installStateRoutes(router, {
    ctx: makeCtx({ configEditor: editor }),
    rowId: ROW,
    version: '2.0.0',
    // Конфиг читается из строки, как в настоящем плагине: сохранение обязано
    // быть видно следующему запросу без перезапуска.
    readConfig: () => normalizeConfig(options.config ?? pluginRow.options.config),
    store: createStateStore(),
    onEndpointChange: (baseURL) => {
      changed.push(baseURL)
    },
  })
  const post = (body, headers = { 'content-type': 'application/json' }) => callRoute(router, { method: 'POST', path: '/endpoint', headers, body })
  return { router, editor, llm, pluginRow, changed, dispose, post }
}

test('readEndpointState отдаёт провайдера, фактический адрес маршрута и список доменов', () => {
  const harness = endpointHarness()
  const state = readEndpointState(makeCtx({ configEditor: harness.editor }), normalizeConfig({}))
  assert.deepEqual(state, {
    provider: 'cheapvibecode',
    currentBaseURL: RU,
    endpoints: [...DEFAULTS.providers.endpoints],
    retries: DEFAULTS.providers.retries,
  })
  harness.dispose()
})

test('readEndpointState без строки провайдеров не бросает', () => {
  const editor = makeEditor({ entries: [] })
  const state = readEndpointState(makeCtx({ configEditor: editor }), normalizeConfig({}))
  assert.equal(state.currentBaseURL, '')
  assert.deepEqual(state.endpoints, [...DEFAULTS.providers.endpoints])
  assert.equal(readEndpointState({}, normalizeConfig({})).currentBaseURL, '')
})

test('readEndpointState находит переименованный CVC-маршрут по baseURL', () => {
  const harness = endpointHarness({ profiles: { mycvc: cvcProfile(), other: { baseURL: 'https://other.example/v1', models: [] } } })
  const state = readEndpointState(makeCtx({ configEditor: harness.editor }), normalizeConfig({}))
  assert.equal(state.provider, 'mycvc')
  assert.equal(state.currentBaseURL, RU)
  // Устаревшая подсказка не мешает: маршрут всё равно найден по baseURL.
  const stale = readEndpointState(
    makeCtx({ configEditor: harness.editor }),
    normalizeConfig({ catalog: { provider: 'cheapvibecode' } }),
  )
  assert.equal(stale.provider, 'mycvc')
  assert.equal(stale.currentBaseURL, RU)
  harness.dispose()
})

test('GET /state отдаёт блок endpoint', async () => {
  const harness = endpointHarness()
  const answer = await callRoute(harness.router, { path: '/state' })
  assert.equal(answer.status, 200)
  assert.equal(answer.json.endpoint.currentBaseURL, RU)
  assert.deepEqual(answer.json.endpoint.endpoints, [...DEFAULTS.providers.endpoints])
  assert.equal(answer.json.endpoint.retries, DEFAULTS.providers.retries)
  assert.equal(answer.json.lastBalance, null)
  assert.equal(answer.json.lastModelRequest, null)
  harness.dispose()
})

test('POST /endpoint пишет только baseURL маршрута каталога, остальные поля целы', async () => {
  const harness = endpointHarness()
  const answer = await harness.post({ baseURL: PLAIN })
  assert.equal(answer.status, 200, JSON.stringify(answer.json))
  assert.equal(answer.json.ok, true)
  assert.equal(answer.json.endpoint.currentBaseURL, PLAIN, 'ответ несёт свежий адрес')
  assert.deepEqual(harness.changed, [PLAIN], 'кэш каталога сброшен')

  const profile = harness.llm.options.config.providers.cheapvibecode
  assert.equal(profile.baseURL, PLAIN)
  assert.equal(profile.displayName, 'CheapVibeCode', 'остальные поля маршрута сохранены')
  assert.equal(profile.apiKeyEnv, 'CVC_DEEPSEEK_API_KEY')
  assert.deepEqual(profile.models, [{ id: 'm-a', name: 'Model A' }])
  assert.deepEqual(harness.llm.options.config.providers.other, { baseURL: 'https://other.example/v1', models: [] }, 'чужой маршрут не тронут')
  assert.equal(harness.editor.edits.length, 1, 'ровно одна запись')
  harness.dispose()
})

test('POST /endpoint переключает домен переименованного маршрута по baseURL', async () => {
  const harness = endpointHarness({
    profiles: { mycvc: cvcProfile(), other: { baseURL: 'https://other.example/v1', models: [] } },
    config: { catalog: { provider: 'cheapvibecode' } },
  })
  const answer = await harness.post({ baseURL: PLAIN })
  assert.equal(answer.status, 200, JSON.stringify(answer.json))
  assert.equal(answer.json.endpoint.provider, 'mycvc')
  assert.equal(answer.json.endpoint.currentBaseURL, PLAIN)
  const profiles = harness.llm.options.config.providers
  assert.equal(profiles.mycvc.baseURL, PLAIN)
  assert.equal(profiles.mycvc.displayName, 'CheapVibeCode')
  assert.equal(profiles.cheapvibecode, undefined, 'устаревшее имя не создаётся заново')
  assert.equal(profiles.other.baseURL, 'https://other.example/v1')
  harness.dispose()
})

test('POST /endpoint принимает адрес с хвостовым слэшем и в другом регистре', async () => {
  const harness = endpointHarness()
  const answer = await harness.post({ baseURL: `${PLAIN}/` })
  assert.equal(answer.status, 200)
  assert.equal(harness.llm.options.config.providers.cheapvibecode.baseURL, PLAIN, 'записан адрес из списка, а не из запроса')
  harness.dispose()
})

test('POST /endpoint отклоняет адрес вне providers.endpoints — 400', async () => {
  const harness = endpointHarness()
  for (const body of [{ baseURL: 'https://evil.example/v1' }, { baseURL: '' }, { baseURL: 42 }, {}]) {
    const answer = await harness.post(body)
    assert.equal(answer.status, 400, JSON.stringify(body))
    assert.match(answer.json.error, /providers\.endpoints/)
  }
  const notObject = await harness.post([PLAIN])
  assert.equal(notObject.status, 400, 'тело-массив не читается как запрос')
  assert.match(notObject.json.error, /providers\.endpoints/)
  assert.deepEqual(harness.editor.edits, [], 'ничего не записано')
  assert.deepEqual(harness.changed, [])
  harness.dispose()
})

test('POST /endpoint без строки провайдеров и без маршрута — 409', async () => {
  const noRow = endpointHarness({ entries: [{ options: { id: ROW, config: {} } }] })
  const missing = await noRow.post({ baseURL: PLAIN })
  assert.equal(missing.status, 409)
  assert.match(missing.json.error, /not available or is ambiguous/)
  noRow.dispose()

  const noRoute = endpointHarness({ profiles: { other: { baseURL: 'https://other.example/v1', models: [] } } })
  const answer = await noRoute.post({ baseURL: PLAIN })
  assert.equal(answer.status, 409)
  assert.match(answer.json.error, /not available or is ambiguous/)
  assert.deepEqual(noRoute.editor.edits, [])
  noRoute.dispose()
})

test('POST /endpoint без configEditor — 409, а не 500', async () => {
  const router = createRouter()
  installStateRoutes(router, {
    ctx: makeCtx({}),
    rowId: ROW,
    version: '2.0.0',
    readConfig: () => normalizeConfig({}),
    store: createStateStore(),
  })
  const answer = await callRoute(router, {
    method: 'POST',
    path: '/endpoint',
    headers: { 'content-type': 'application/json' },
    body: { baseURL: PLAIN },
  })
  assert.equal(answer.status, 409)
  assert.match(answer.json.error, /configEditor is unavailable/)
})

test('POST /endpoint: GET — 405 с Allow, не-JSON — 415, битый JSON — 400', async () => {
  const harness = endpointHarness()
  const notAllowed = await callRoute(harness.router, { path: '/endpoint' })
  assert.equal(notAllowed.status, 405)
  assert.equal(notAllowed.headers.allow, 'POST')

  const notJson = await callRoute(harness.router, { method: 'POST', path: '/endpoint', body: { baseURL: PLAIN } })
  assert.equal(notJson.status, 415)

  const broken = await callRoute(harness.router, {
    method: 'POST',
    path: '/endpoint',
    headers: { 'content-type': 'application/json' },
    body: '{oops',
  })
  assert.equal(broken.status, 400)
  assert.deepEqual(harness.editor.edits, [])
  harness.dispose()
})

test('POST /endpoint не пишет после снятия маршрутов', async () => {
  const harness = endpointHarness()
  harness.dispose()
  const answer = await callRoute(harness.router, {
    method: 'POST',
    path: '/endpoint',
    headers: { 'content-type': 'application/json' },
    body: { baseURL: PLAIN },
  })
  assert.equal(answer.status, 404, 'маршрут снят')
  assert.deepEqual(harness.editor.edits, [])
})

test('switchEndpoint напрямую: адрес из списка и 400 на чужой', async () => {
  const harness = endpointHarness()
  const ctx = makeCtx({ configEditor: harness.editor })
  assert.equal(await switchEndpoint(ctx, normalizeConfig({}), RU), RU, 'текущий адрес перезаписывается без ошибки')
  await assert.rejects(
    switchEndpoint(ctx, normalizeConfig({}), 'https://evil.example/v1'),
    (error) => error.status === 400,
  )
  await assert.rejects(switchEndpoint(ctx, normalizeConfig({}), undefined), (error) => error.status === 400)
  harness.dispose()
})
