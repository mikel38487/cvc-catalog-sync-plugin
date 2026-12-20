/**
 * Стор и чистая логика клиентской половины: конфиг, форма, коэффициенты, баланс.
 *
 * Ни браузера, ни React: только `node --test` и поддельный `fetch`/DOM. Всё,
 * что можно проверить без рендера, проверяется здесь — тогда падение
 * `client-render.test.mjs` сразу указывает на React-слой, а не на модель данных.
 *
 * Запуск: node --test test/client-store.test.mjs
 */
import assert from 'node:assert/strict'
import test from 'node:test'

const { createApi, createStore, applyState, applySaved, initialState, readEndpoint, readLastBalance, readOnboarding, readRoute } = await import(
  new URL('../src/client/store.js', import.meta.url).href
)
const {
  DEFAULT_CONFIG,
  FIELD_LIST,
  FEATURE_ITEMS,
  FEATURE_KEYS,
  GROUPS,
  coerceValue,
  createDraft,
  defaultsDraft,
  draftToConfig,
  fieldsOfGroup,
  isDirty,
  isHttpUrl,
  readField,
  readFeatures,
  validateDraft,
  withFeature,
  withField,
} = await import(new URL('../src/client/config-form.js', import.meta.url).href)
const {
  BADGE_ATTR,
  badgeHint,
  clearBadges,
  decorate,
  formatMultiplier,
  indexPayload,
  tierOf,
  watch,
} = await import(new URL('../src/client/coefficients.js', import.meta.url).href)
const {
  POS_KEY,
  clampPos,
  clearPos,
  dotState,
  formatTime,
  formatUnits,
  loadPos,
  savePos,
} = await import(new URL('../src/client/panel-pos.js', import.meta.url).href)
const { DICTIONARIES } = await import(new URL('../src/client/i18n.js', import.meta.url).href)

/** Поддельный `fetch`: запоминает вызовы и отдаёт заранее заданные ответы. */
function makeFetch(responses) {
  const calls = []
  const queue = [...responses]
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    const next = queue.shift()
    if (next === undefined) throw new Error(`unexpected request: ${url}`)
    if (next instanceof Error) throw next
    return {
      ok: next.status === undefined || next.status < 400,
      status: next.status ?? 200,
      async json() {
        if (next.raw !== undefined) return next.raw
        if (next.json instanceof Error) throw next.json
        return next.json
      },
    }
  }
  return { fetchImpl, calls }
}

/** Валидный конфиг 2.0.0 для подстановки в ответы. */
function configFixture() {
  return {
    features: { catalogSync: true, coefficients: true, balance: true, domainFallback: true },
    providers: {
      match: ['cheapvibecode.ru'],
      entryId: 'llm-pi-ai',
      apiKeyEnv: 'CVC_DEEPSEEK_API_KEY',
      baseURL: 'https://ru.cheapvibecode.ru/v1',
      endpoints: ['https://ru.cheapvibecode.ru/v1', 'https://cheapvibecode.ru/v1'],
      retries: 5,
      modelFallback: true,
      timeoutMs: 20000,
    },
    catalog: { provider: 'cheapvibecode', autoSync: true, intervalHours: 24, startupDelayMs: 5000, minModelRatio: 0.8, keepModels: [], installerUrls: ['https://ru.cheapvibecode.ru/idhw'], syncAllowlist: true, allowlistEntryId: 'subagent-model-selection-settings', levelsCacheMinutes: 360 },
    coefficients: { refreshMinutes: 10, showFast: true },
    balance: { refreshSeconds: 0, showDelta: true },
  }
}

// ---------------------------------------------------------------- HTTP-слой

test('createApi собирает запрос и разбирает JSON', async () => {
  const { fetchImpl, calls } = makeFetch([{ json: { ok: true } }])
  const call = createApi(fetchImpl)
  const payload = await call('GET', '/state')
  assert.deepEqual(payload, { ok: true })
  assert.equal(calls[0].url, '/cvc/state')
  assert.equal(calls[0].init.method, 'GET')
  assert.equal(calls[0].init.headers.accept, 'application/json')
  assert.equal(calls[0].init.body, undefined)
})

test('createApi шлёт тело с JSON content-type', async () => {
  const { fetchImpl, calls } = makeFetch([{ json: { ok: true } }])
  const call = createApi(fetchImpl)
  await call('PUT', '/config', { config: { a: 1 } })
  assert.equal(calls[0].init.method, 'PUT')
  assert.equal(calls[0].init.headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(calls[0].init.body), { config: { a: 1 } })
})

test('createApi переносит поля ошибки хоста в сообщение', async () => {
  const { fetchImpl } = makeFetch([{ status: 400, json: { error: 'invalid', fields: ['minModelRatio', 'timeoutMs'] } }])
  const call = createApi(fetchImpl)
  await assert.rejects(call('PUT', '/config', {}), (error) => {
    assert.equal(error.status, 400)
    assert.deepEqual(error.fields, ['minModelRatio', 'timeoutMs'])
    assert.match(error.message, /minModelRatio/)
    return true
  })
})

test('createApi падает понятной ошибкой на не-JSON и на неизвестный статус', async () => {
  const { fetchImpl } = makeFetch([{ status: 404, json: new Error('not json') }])
  const call = createApi(fetchImpl)
  await assert.rejects(call('GET', '/state'), /HTTP 404/)
})

test('readRoute возвращает ошибку вместо исключения', async () => {
  const { fetchImpl } = makeFetch([{ status: 404, json: { error: 'disabled' } }])
  const result = await readRoute(fetchImpl, '/balance')
  assert.equal(result.ok, false)
  assert.equal(result.status, 404)
})

test('readRoute ловит падение сети', async () => {
  const { fetchImpl } = makeFetch([new Error('offline')])
  const result = await readRoute(fetchImpl, '/coefficients')
  assert.equal(result.ok, false)
  assert.match(result.error, /offline/)
})

// ------------------------------------------------------------ разбор состояния

test('applyState разбирает полный ответ /cvc/state', () => {
  const config = configFixture()
  const state = applyState({
    version: '2.0.0',
    features: { catalogSync: true, coefficients: false, balance: true },
    config,
    configShape: 'v2',
    status: { action: 'plan', ok: true },
    lastRun: { action: 'apply', ok: true },
    patchPath: 'C:/p/cordis.patch.yml',
    rowId: 'cvc-catalog-sync',
  })
  assert.equal(state.loaded, true)
  assert.equal(state.version, '2.0.0')
  assert.deepEqual(state.features, { catalogSync: true, coefficients: false, balance: true, domainFallback: true })
  assert.deepEqual(state.config, config)
  assert.equal(state.configShape, 'v2')
  assert.equal(state.patchPath, 'C:/p/cordis.patch.yml')
  assert.equal(state.rowId, 'cvc-catalog-sync')
  assert.equal(state.lastRun.action, 'apply')
})

test('applyState берёт функции из конфига, если отдельного поля нет', () => {
  const config = configFixture()
  config.features = { catalogSync: false, coefficients: true, balance: false, domainFallback: true }
  const state = applyState({ config, configShape: 'legacy' })
  assert.deepEqual(state.features, { catalogSync: false, coefficients: true, balance: false, domainFallback: true })
  assert.equal(state.configShape, 'legacy')
})

test('applyState без lastRun показывает status и не ломается на пустом ответе', () => {
  const withStatus = applyState({ status: { action: 'plan', ok: false } })
  assert.equal(withStatus.lastRun.action, 'plan')
  const empty = applyState(null)
  assert.equal(empty.loaded, true)
  assert.equal(empty.config, null)
  assert.equal(empty.version, '')
  assert.deepEqual(empty.features, { catalogSync: true, coefficients: true, balance: true, domainFallback: true })
})

test('applyState сохраняет прежний lastRun, если ответ его не прислал', () => {
  const previous = { lastRun: { action: 'apply', ok: true } }
  const state = applyState({ status: { action: 'plan', ok: true } }, previous)
  assert.equal(state.lastRun.action, 'plan')
  const withoutStatus = applyState({}, previous)
  assert.equal(withoutStatus.lastRun.action, 'apply')
})

test('applySaved берёт конфиг и функции из ответа PUT', () => {
  const previous = { ...initialState(), config: configFixture() }
  const config = configFixture()
  config.features.balance = false
  const state = applySaved({ ok: true, config, features: { catalogSync: true, coefficients: true, balance: false, domainFallback: true } }, previous)
  assert.deepEqual(state.features, { catalogSync: true, coefficients: true, balance: false, domainFallback: true })
  assert.equal(state.config.balance.refreshSeconds, 0)
  assert.equal(state.configShape, 'v2')
})

test('applySaved без конфига оставляет прежний', () => {
  const previous = { ...initialState(), config: configFixture() }
  const state = applySaved({ ok: true }, previous)
  assert.deepEqual(state.config, previous.config)
})

test('initialState держит null для домена и последних запросов', () => {
  const state = initialState()
  assert.equal(state.endpoint, null)
  assert.equal(state.lastBalance, null)
  assert.equal(state.lastModelRequest, null)
})

test('applyState разбирает endpoint, lastBalance и lastModelRequest', () => {
  const endpoint = { provider: 'cheapvibecode', currentBaseURL: 'https://cheapvibecode.ru/v1', endpoints: ['https://ru.cheapvibecode.ru/v1', 'https://cheapvibecode.ru/v1'], retries: 5 }
  const lastModelRequest = { at: 'T', configuredDomain: 'ru.cheapvibecode.ru', usedDomain: 'cheapvibecode.ru', fallback: true, ok: true, attempts: [] }
  const state = applyState({
    config: configFixture(),
    endpoint,
    lastBalance: {
      fetchedAt: 'T',
      providers: [{
        provider: 'cheapvibecode',
        displayName: 'CheapVibeCode',
        baseURL: 'https://ru.cheapvibecode.ru',
        apiKeyEnv: 'A',
        keySet: true,
        usedBaseURL: 'https://cheapvibecode.ru',
        usedDomain: 'cheapvibecode.ru',
        fallback: true,
        attempts: 2,
        attemptDomains: ['ru.cheapvibecode.ru', 'cheapvibecode.ru'],
        balanceUnits: 1,
        spentSinceLast: null,
        balanceError: '',
      }],
    },
    lastModelRequest,
  })
  assert.deepEqual(state.endpoint, endpoint)
  assert.deepEqual(state.lastBalance, {
    fetchedAt: 'T',
    providers: [{
      provider: 'cheapvibecode',
      displayName: 'CheapVibeCode',
      usedDomain: 'cheapvibecode.ru',
      fallback: true,
      attempts: 2,
      balanceUnits: 1,
      balanceError: '',
    }],
  }, 'служебные baseURL/apiKeyEnv/attemptDomains в состояние страницы не попадают')
  assert.deepEqual(state.lastModelRequest, lastModelRequest)
})

test('readLastBalance приводит строки к подмножеству страницы', () => {
  assert.equal(readLastBalance(null), null)
  assert.equal(readLastBalance([1]), null)
  const previous = { fetchedAt: 'old', providers: [] }
  assert.equal(readLastBalance('x', previous), previous, 'мусор не затирает прежний снимок')
  assert.deepEqual(readLastBalance({}), { fetchedAt: '', providers: [] })
  assert.deepEqual(readLastBalance({ fetchedAt: 'T', providers: [{ provider: 'p', balanceUnits: Number.NaN, attempts: 'x', fallback: 'yes' }] }), {
    fetchedAt: 'T',
    providers: [{ provider: 'p', displayName: '', usedDomain: '', fallback: false, attempts: 0, balanceUnits: null, balanceError: '' }],
  })
})

test('applyState нормализует мусорный endpoint и сохраняет прежний', () => {
  const previous = { endpoint: { provider: 'cheapvibecode', currentBaseURL: 'https://a/v1', endpoints: ['https://a/v1'], retries: 2 } }
  assert.equal(applyState({ config: configFixture(), endpoint: 'https://a/v1' }, previous).endpoint, previous.endpoint)
  assert.equal(applyState({ config: configFixture() }, previous).endpoint, previous.endpoint, 'без поля прежнее значение остаётся')
  const parsed = applyState({ config: configFixture(), endpoint: { endpoints: ['https://a/v1', 7, ''], retries: 'x' } })
  assert.deepEqual(parsed.endpoint, { provider: '', currentBaseURL: '', endpoints: ['https://a/v1'], retries: 0 })
  assert.equal(applyState({ config: configFixture(), lastBalance: [1] }).lastBalance, null)
  assert.equal(applyState({ config: configFixture(), lastModelRequest: 'x' }).lastModelRequest, null)
})

test('applySaved подхватывает свежий endpoint из ответа переключения', () => {
  const previous = { ...initialState(), config: configFixture(), endpoint: { provider: 'cheapvibecode', currentBaseURL: 'https://ru.cheapvibecode.ru/v1', endpoints: ['https://ru.cheapvibecode.ru/v1', 'https://cheapvibecode.ru/v1'], retries: 5 } }
  const state = applySaved({
    ok: true,
    config: configFixture(),
    features: configFixture().features,
    endpoint: { provider: 'cheapvibecode', currentBaseURL: 'https://cheapvibecode.ru/v1', endpoints: ['https://ru.cheapvibecode.ru/v1', 'https://cheapvibecode.ru/v1'], retries: 5 },
  }, previous)
  assert.equal(state.endpoint.currentBaseURL, 'https://cheapvibecode.ru/v1', 'кнопки увидят новый домен без GET /state')
  assert.equal(state.configShape, 'v2')
})

test('applySaved не теряет legacy-подсказку, если ответ форму патча не прислал', () => {
  const previous = { ...initialState(), config: configFixture(), configShape: 'legacy' }
  const switched = applySaved({ ok: true, config: configFixture(), features: configFixture().features }, previous)
  assert.equal(switched.configShape, 'legacy', 'переключение домена не меняет форму конфига')
  const saved = applySaved({ ok: true, config: configFixture(), features: configFixture().features, configShape: 'v2' }, previous)
  assert.equal(saved.configShape, 'v2', 'сохранение groups-конфига подсказку снимает')
  const stillLegacy = applySaved({ ok: true, config: configFixture(), features: configFixture().features, configShape: 'legacy' }, { ...previous, configShape: 'v2' })
  assert.equal(stillLegacy.configShape, 'legacy')
  assert.equal(applySaved({ ok: true, configShape: 'что-то ещё' }, previous).configShape, 'legacy', 'мусорное значение игнорируется')
})

test('store.balance() кладёт снимок в lastBalance и оповещает подписчиков', async () => {
  const balanceBody = {
    fetchedAt: '2026-12-16T10:00:00.000Z',
    providers: [{
      provider: 'cheapvibecode',
      displayName: 'CheapVibeCode',
      baseURL: 'https://cheapvibecode.ru',
      apiKeyEnv: 'A',
      keySet: true,
      usedBaseURL: 'https://cheapvibecode.ru',
      usedDomain: 'cheapvibecode.ru',
      fallback: true,
      attempts: 2,
      attemptDomains: ['ru.cheapvibecode.ru', 'cheapvibecode.ru'],
      balanceUnits: 512,
      spentSinceLast: null,
      balanceError: '',
    }],
  }
  const { fetchImpl } = makeFetch([
    { json: { version: '2.0.0', config: configFixture(), configShape: 'v2' } },
    { json: balanceBody },
  ])
  const store = createStore({ fetch: fetchImpl })
  await store.refresh()
  assert.equal(store.getState().lastBalance, null, 'до замера данных нет')

  const seen = []
  const off = store.subscribe((next) => seen.push(next.lastBalance))
  const result = await store.balance()
  off()

  assert.equal(result.ok, true)
  const row = store.getState().lastBalance.providers[0]
  assert.equal(row.usedDomain, 'cheapvibecode.ru')
  assert.equal(row.fallback, true)
  assert.equal(row.attempts, 2)
  assert.equal(row.balanceUnits, 512)
  assert.equal('apiKeyEnv' in row, false, 'служебные поля в состояние страницы не копируются')
  assert.equal(seen.length, 1, 'подписчик увидел ровно одно обновление')
})

test('store.balance() при ошибке прежний снимок не затирает', async () => {
  const { fetchImpl } = makeFetch([
    { json: { version: '2.0.0', config: configFixture(), configShape: 'v2', lastBalance: { fetchedAt: 'old', providers: [{ provider: 'cheapvibecode', usedDomain: 'ru.cheapvibecode.ru' }] } } },
    { status: 500, json: { error: 'boom' } },
  ])
  const store = createStore({ fetch: fetchImpl })
  await store.refresh()
  assert.equal(store.getState().lastBalance.providers[0].usedDomain, 'ru.cheapvibecode.ru')
  const result = await store.balance()
  assert.equal(result.ok, false)
  assert.equal(store.getState().lastBalance.providers[0].usedDomain, 'ru.cheapvibecode.ru')
})

test('store.save подхватывает обновлённый список доменов из ответа PUT', async () => {
  const config = configFixture()
  config.providers.endpoints = ['https://a.example/v1', 'https://b.example/v1', 'https://c.example/v1']
  config.providers.retries = 2
  const { fetchImpl, calls } = makeFetch([
    { json: { version: '2.0.0', config: configFixture(), configShape: 'v2', endpoint: { provider: 'cheapvibecode', currentBaseURL: 'https://ru.cheapvibecode.ru/v1', endpoints: ['https://ru.cheapvibecode.ru/v1', 'https://cheapvibecode.ru/v1'], retries: 5 } } },
    { json: { ok: true, config, features: config.features, configShape: 'v2', endpoint: { provider: 'cheapvibecode', currentBaseURL: 'https://ru.cheapvibecode.ru/v1', endpoints: config.providers.endpoints, retries: 2 } } },
  ])
  const store = createStore({ fetch: fetchImpl })
  await store.refresh()
  assert.equal(store.getState().endpoint.endpoints.length, 2)

  await store.save(config)
  assert.equal(calls[1].init.method, 'PUT')
  assert.equal(store.getState().endpoint.endpoints.length, 3, 'кнопки переключателя видят новый список без перезагрузки')
  assert.deepEqual(store.getState().endpoint.endpoints, config.providers.endpoints)
  assert.equal(store.getState().endpoint.retries, 2, 'бюджет попыток в подписи тоже свежий')
})

test('store.setEndpoint шлёт POST /cvc/endpoint и обновляет состояние', async () => {
  const endpoint = { provider: 'cheapvibecode', currentBaseURL: 'https://cheapvibecode.ru/v1', endpoints: ['https://ru.cheapvibecode.ru/v1', 'https://cheapvibecode.ru/v1'], retries: 5 }
  const { fetchImpl, calls } = makeFetch([
    { json: { version: '2.0.0', config: configFixture(), configShape: 'v2', endpoint: { ...endpoint, currentBaseURL: 'https://ru.cheapvibecode.ru/v1' } } },
    { json: { ok: true, config: configFixture(), features: configFixture().features, endpoint } },
  ])
  const store = createStore({ fetch: fetchImpl })
  await store.refresh()
  assert.equal(store.getState().endpoint.currentBaseURL, 'https://ru.cheapvibecode.ru/v1')

  const seen = []
  const off = store.subscribe((next) => seen.push(next.endpoint?.currentBaseURL))
  const state = await store.setEndpoint('https://cheapvibecode.ru/v1')
  off()

  assert.equal(calls.length, 2)
  assert.equal(calls[1].url, '/cvc/endpoint')
  assert.equal(calls[1].init.method, 'POST')
  assert.equal(calls[1].init.headers['content-type'], 'application/json')
  assert.deepEqual(JSON.parse(calls[1].init.body), { baseURL: 'https://cheapvibecode.ru/v1' })
  assert.equal(state.endpoint.currentBaseURL, 'https://cheapvibecode.ru/v1')
  assert.deepEqual(seen, ['https://cheapvibecode.ru/v1'], 'подписчик увидел ровно одно обновление')
})

test('store.setEndpoint пробрасывает ошибку хоста и не меняет состояние', async () => {
  const endpoint = { provider: 'cheapvibecode', currentBaseURL: 'https://ru.cheapvibecode.ru/v1', endpoints: ['https://ru.cheapvibecode.ru/v1'], retries: 5 }
  const { fetchImpl } = makeFetch([
    { json: { version: '2.0.0', config: configFixture(), configShape: 'v2', endpoint } },
    { status: 400, json: { error: 'baseURL must be one of providers.endpoints' } },
  ])
  const store = createStore({ fetch: fetchImpl })
  await store.refresh()
  await assert.rejects(store.setEndpoint('https://evil.example/v1'), /providers\.endpoints/)
  assert.equal(store.getState().endpoint.currentBaseURL, 'https://ru.cheapvibecode.ru/v1', 'домен не изменился')
})

test('readOnboarding нормализует блок и не пропускает посторонние поля', () => {
  const parsed = readOnboarding({
    routeConfigured: true,
    provider: 'my-cvc',
    baseURL: 'https://ru.cheapvibecode.ru/v1',
    apiKeyRef: 'CVC_DEEPSEEK_API_KEY',
    keyConfigured: true,
    keySource: 'file',
    keyWritable: true,
    candidates: ['my-cvc', 42],
    hint: 'cheapvibecode',
    apiKey: 'sk-secret',
    key: 'sk-secret',
  })
  assert.deepEqual(parsed, {
    routeConfigured: true,
    provider: 'my-cvc',
    baseURL: 'https://ru.cheapvibecode.ru/v1',
    apiKeyRef: 'CVC_DEEPSEEK_API_KEY',
    keyConfigured: true,
    keySource: 'file',
    keyWritable: true,
    candidates: ['my-cvc'],
    hint: 'cheapvibecode',
  })
  assert.equal('apiKey' in parsed, false)
  assert.equal('key' in parsed, false)
  assert.equal(readOnboarding(null, parsed), parsed, 'пропущенное поле сохраняет прежнее значение')
  assert.equal(readOnboarding(undefined, null), null)
})

test('store.onboard шлёт POST /cvc/onboard и перечитывает состояние', async () => {
  const setup = { routeConfigured: false, provider: '', baseURL: '', apiKeyRef: 'CVC_DEEPSEEK_API_KEY', keyConfigured: false, keySource: '', keyWritable: true, candidates: [], hint: '' }
  const connected = { ...setup, routeConfigured: true, provider: 'my-cvc', baseURL: 'https://ru.cheapvibecode.ru/v1', keyConfigured: true, keySource: 'file', candidates: ['my-cvc'] }
  const { fetchImpl, calls } = makeFetch([
    { json: { version: '2.0.0', config: configFixture(), configShape: 'v2', onboarding: setup } },
    { json: { ok: true, provider: 'my-cvc', models: 2, warnings: [] } },
    { json: { version: '2.0.0', config: configFixture(), configShape: 'v2', onboarding: connected } },
  ])
  const store = createStore({ fetch: fetchImpl })
  await store.refresh()
  assert.equal(store.getState().onboarding.routeConfigured, false)

  const result = await store.onboard({
    apiKey: 'sk-test',
    provider: 'my-cvc',
    baseURL: 'https://ru.cheapvibecode.ru/v1',
    setDefault: false,
  })
  assert.equal(result.ok, true)
  assert.equal(calls.length, 3)
  assert.equal(calls[1].url, '/cvc/onboard')
  assert.equal(calls[1].init.method, 'POST')
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    apiKey: 'sk-test',
    provider: 'my-cvc',
    baseURL: 'https://ru.cheapvibecode.ru/v1',
    setDefault: false,
  })
  assert.equal(calls[2].url, '/cvc/state')
  assert.equal(store.getState().onboarding.routeConfigured, true)
  assert.equal(store.getState().onboarding.provider, 'my-cvc')
})

test('store.onboard пробрасывает ошибку хоста и не меняет состояние', async () => {
  const setup = { routeConfigured: false, provider: '', baseURL: '', apiKeyRef: 'CVC_DEEPSEEK_API_KEY', keyConfigured: false, keySource: '', keyWritable: true, candidates: [], hint: '' }
  const { fetchImpl, calls } = makeFetch([
    { json: { version: '2.0.0', config: configFixture(), configShape: 'v2', onboarding: setup } },
    { status: 400, json: { ok: false, error: 'API key is required: paste it' } },
  ])
  const store = createStore({ fetch: fetchImpl })
  await store.refresh()
  await assert.rejects(store.onboard({ apiKey: '' }), /API key is required/)
  assert.equal(calls.length, 2, 'после ошибки состояние не перечитывается')
  assert.equal(store.getState().onboarding.routeConfigured, false)
})

// --------------------------------------------------------------------- стор

test('стор загружает состояние и оповещает подписчиков', async () => {
  const config = configFixture()
  const body = { version: '2.0.0', features: { catalogSync: true, coefficients: true, balance: true, domainFallback: true }, config, configShape: 'v2', status: { ok: true }, patchPath: 'P', rowId: 'cvc-catalog-sync' }
  const { fetchImpl, calls } = makeFetch([{ json: body }, { json: body }])
  const store = createStore({ fetch: fetchImpl })
  const seen = []
  const off = store.subscribe((state) => seen.push(state.loaded))
  assert.equal(store.getState().loaded, false)
  const state = await store.refresh()
  assert.equal(calls[0].url, '/cvc/state')
  assert.equal(state.loaded, true)
  assert.equal(seen.length, 2, 'loading and loaded both notify')
  assert.deepEqual(seen, [false, true])
  off()
  await store.refresh()
  assert.equal(seen.length, 2, 'unsubscribed listener is not called')})

test('стор схлопывает параллельные refresh в один запрос', async () => {
  const config = configFixture()
  const { fetchImpl, calls } = makeFetch([{ json: { config, features: config.features } }])
  const store = createStore({ fetch: fetchImpl })
  await Promise.all([store.refresh(), store.refresh(), store.refresh()])
  assert.equal(calls.length, 1)
})

test('стор запоминает ошибку загрузки и отдаёт её странице', async () => {
  const { fetchImpl } = makeFetch([{ status: 500, json: { error: 'boom' } }])
  const store = createStore({ fetch: fetchImpl })
  await assert.rejects(store.refresh(), /boom/)
  assert.equal(store.getState().error, 'boom')
  assert.equal(store.getState().loading, false)
})

test('стор сохраняет конфиг телом {config} и обновляет функции', async () => {
  const config = configFixture()
  const saved = configFixture()
  saved.features.coefficients = false
  const { fetchImpl, calls } = makeFetch([{ json: { ok: true, config: saved, features: saved.features } }])
  const changes = []
  const store = createStore({ fetch: fetchImpl, onFeatures: (features) => changes.push(features) })
  await store.save(config)
  assert.equal(calls[0].init.method, 'PUT')
  assert.equal(calls[0].url, '/cvc/config')
  assert.deepEqual(JSON.parse(calls[0].init.body), { config })
  assert.equal(store.getState().features.coefficients, false)
  assert.equal(changes.length, 1, 'feature change is reported once')
})

test('стор не зовёт onFeatures, когда набор функций не изменился', async () => {
  const config = configFixture()
  const answer = { json: { ok: true, config, features: config.features } }
  const { fetchImpl } = makeFetch([{ ...answer }, { ...answer }])
  const changes = []
  const store = createStore({ fetch: fetchImpl, onFeatures: (features) => changes.push(features) })
  await store.save(config)
  await store.save(config)
  assert.equal(changes.length, 0)
})

test('стор запускает прогон и кладёт результат в lastRun', async () => {
  const { fetchImpl, calls } = makeFetch([{ json: { action: 'apply', ok: true, applied: true, added: [] } }])
  const store = createStore({ fetch: fetchImpl })
  const result = await store.run('apply', true)
  assert.equal(calls[0].init.method, 'POST')
  assert.equal(calls[0].url, '/cvc/run')
  assert.deepEqual(JSON.parse(calls[0].init.body), { action: 'apply', force: true })
  assert.equal(result.ok, true)
  assert.equal(store.getState().lastRun.action, 'apply')
})

test('стор запрашивает коэффициенты и баланс без исключений', async () => {
  const { fetchImpl, calls } = makeFetch([
    { json: { models: [], providers: [] } },
    { status: 404, json: { error: 'off' } },
  ])
  const store = createStore({ fetch: fetchImpl })
  const coefficients = await store.coefficients()
  const balance = await store.balance()
  assert.equal(coefficients.ok, true)
  assert.equal(balance.ok, false)
  assert.equal(calls[0].url, '/cvc/coefficients')
  assert.equal(calls[1].url, '/cvc/balance')
})

// -------------------------------------------------------------- модель формы

test('умолчания формы совпадают со схемой §2', () => {
  assert.deepEqual(DEFAULT_CONFIG.catalog.installerUrls, ['https://ru.cheapvibecode.ru/idhw', 'https://ru.cheapvibecode.ru/idhl'])
  assert.equal(DEFAULT_CONFIG.catalog.intervalHours, 24)
  assert.equal(DEFAULT_CONFIG.catalog.minModelRatio, 0.8)
  assert.equal(DEFAULT_CONFIG.catalog.levelsCacheMinutes, 360)
  assert.equal(DEFAULT_CONFIG.coefficients.refreshMinutes, 10)
  assert.equal(DEFAULT_CONFIG.balance.refreshSeconds, 0)
  assert.equal(DEFAULT_CONFIG.providers.timeoutMs, 20000)
  assert.equal(DEFAULT_CONFIG.providers.baseURL, 'https://ru.cheapvibecode.ru/v1')
  assert.deepEqual(DEFAULT_CONFIG.features, { catalogSync: true, coefficients: true, balance: true, domainFallback: true })
  const draft = defaultsDraft()
  assert.equal(draft.values.intervalHours, 24)
  assert.equal(draft.values.provider, '', 'пустое имя — маршрут ищется по baseURL')
  assert.deepEqual(draft.values.installerUrls, ['https://ru.cheapvibecode.ru/idhw', 'https://ru.cheapvibecode.ru/idhl'])
})

test('все поля формы разложены по группам и описаны', () => {
  const ids = FIELD_LIST.map((field) => field.id)
  assert.equal(new Set(ids).size, ids.length, 'field ids are unique')
  for (const field of FIELD_LIST) {
    assert.ok(GROUPS.some((group) => group.id === field.group), `${field.id} belongs to a group`)
    assert.ok(field.labelKey.length > 0)
    assert.ok(field.hintKey.length > 0)
    assert.ok(Array.isArray(field.path) && field.path.length >= 1)
    assert.ok(['text', 'number', 'switch', 'list'].includes(field.kind))
  }
  const total = GROUPS.reduce((sum, group) => sum + fieldsOfGroup(group.id).length, 0)
  assert.equal(total, FIELD_LIST.length)
  assert.deepEqual(FEATURE_ITEMS.map((item) => item.key), [...FEATURE_KEYS])
})

test('черновик читает плоский конфиг 1.x', () => {
  const legacy = {
    provider: 'cheapvibecode',
    baseURL: 'https://ru.cheapvibecode.ru/v1',
    apiKeyEnv: 'CVC_DEEPSEEK_API_KEY',
    entryId: 'llm-pi-ai',
    autoSync: false,
    intervalHours: 6,
    startupDelayMs: 1500,
    minModelRatio: 0.5,
    keepModels: ['x'],
    installerUrls: ['https://ru.cheapvibecode.ru/idhw'],
    syncAllowlist: false,
    allowlistEntryId: 'subagent-model-selection-settings',
    levelsCacheMinutes: 60,
    timeoutMs: 15000,
  }
  const draft = createDraft(legacy)
  assert.equal(draft.values.autoSync, false)
  assert.equal(draft.values.intervalHours, 6)
  assert.equal(draft.values.startupDelayMs, 1500)
  assert.equal(draft.values.minModelRatio, 0.5)
  assert.deepEqual(draft.values.keepModels, ['x'])
  assert.equal(draft.values.syncAllowlist, false)
  assert.equal(draft.values.levelsCacheMinutes, 60)
  assert.equal(draft.values.timeoutMs, 15000)
  assert.equal(draft.values.baseURL, undefined, 'поля baseURL в форме больше нет: адрес берётся из маршрута')
  // Новой группы в 1.x нет: действует умолчание схемы.
  assert.equal(draft.values.refreshMinutes, 10)
  assert.equal(draft.values.refreshSeconds, 0)
  assert.deepEqual(draft.values.endpoints, ['https://ru.cheapvibecode.ru/v1', 'https://cheapvibecode.ru/v1'])
  assert.equal(draft.values.retries, 5)
  assert.equal(draft.values.modelFallback, true)
})

test('черновик предпочитает новый вид плоским ключам', () => {
  const config = configFixture()
  config.intervalHours = 12
  config.catalog = { ...config.catalog, intervalHours: 3 }
  assert.equal(createDraft(config).values.intervalHours, 3)
})

test('draftToConfig собирает группы, убирает устаревшие ключи и хранит чужие', () => {
  const base = {
    ...configFixture(),
    autoSync: true,
    intervalHours: 24,
    someHostOnlyKey: 'keep-me',
  }
  const draft = withField(createDraft(base), 'intervalHours', 7)
  const next = draftToConfig(draft, base)
  assert.equal(next.catalog.intervalHours, 7)
  assert.equal(next.autoSync, undefined, 'legacy key is removed')
  assert.equal(next.intervalHours, undefined)
  assert.equal(next.someHostOnlyKey, 'keep-me')
  assert.deepEqual(next.features, base.features)
  assert.deepEqual(next.providers, base.providers)
})

test('draftToConfig пишет null вместо пустого числа', () => {
  const base = configFixture()
  const draft = withField(createDraft(base), 'intervalHours', Number.NaN)
  const next = draftToConfig(draft, base)
  assert.equal(next.catalog.intervalHours, null)
})

test('черновик сравнивается с конфигом по нормализованным значениям', () => {
  const config = configFixture()
  const draft = createDraft(config)
  assert.equal(isDirty(draft, config), false)
  assert.equal(isDirty(withField(draft, 'intervalHours', 5), config), true)
  assert.equal(isDirty(withFeature(draft, 'balance', false), config), true)
  assert.equal(isDirty(withField(draft, 'keepModels', ['a']), config), true)
})

test('domainFallback сохраняется в черновике и теле конфига', () => {
  const config = configFixture()
  const draft = withFeature(createDraft(config), 'domainFallback', false)
  assert.equal(draft.features.domainFallback, false)
  assert.equal(isDirty(draft, config), true)
  assert.equal(draftToConfig(draft, config).features.domainFallback, false)
})

test('readField берёт умолчание, когда ключа нет ни в группе, ни в 1.x', () => {
  const field = FIELD_LIST.find((item) => item.id === 'timeoutMs')
  assert.equal(readField({}, field), 20000)
  assert.equal(readField(null, field), 20000)
})

test('coerceValue приводит списки и числа', () => {
  const list = FIELD_LIST.find((item) => item.id === 'keepModels')
  assert.deepEqual(coerceValue(list, ' a\n b , c '), ['a', 'b', 'c'])
  assert.deepEqual(coerceValue(list, ['x', '  ', 'y']), ['x', 'y'])
  assert.deepEqual(coerceValue(list, null), [])
  const number = FIELD_LIST.find((item) => item.id === 'intervalHours')
  assert.equal(coerceValue(number, '12'), 12)
  assert.ok(Number.isNaN(coerceValue(number, '')))
  const flag = FIELD_LIST.find((item) => item.id === 'autoSync')
  assert.equal(coerceValue(flag, 'true'), false, 'only a real boolean is on')
})

test('readFeatures отдаёт умолчания без источников', () => {
  assert.deepEqual(readFeatures(null, null), { catalogSync: true, coefficients: true, balance: true, domainFallback: true })
  assert.deepEqual(readFeatures({ coefficients: false }, { features: { catalogSync: false } }), {
    catalogSync: false,
    coefficients: false,
    balance: true,
    domainFallback: true,
  })
})

test('валидация пропускает полный набор умолчаний', () => {
  assert.deepEqual(validateDraft(defaultsDraft()), [])
})

test('валидация ловит долю, адрес, секунды и пустое число', () => {
  const base = defaultsDraft()
  const ratio = validateDraft(withField(base, 'minModelRatio', 5))
  assert.deepEqual(ratio, [{ field: 'minModelRatio', code: 'errRatio' }])
  const urls = validateDraft(withField(base, 'installerUrls', ['ftp://x']))
  assert.deepEqual(urls, [{ field: 'installerUrls', code: 'errUrl' }])
  const seconds = validateDraft(withField(base, 'refreshSeconds', 5))
  assert.deepEqual(seconds, [{ field: 'refreshSeconds', code: 'errSeconds' }])
  const minutes = validateDraft(withField(base, 'refreshMinutes', 0))
  assert.deepEqual(minutes, [{ field: 'refreshMinutes', code: 'errMinutes' }])
  const empty = validateDraft(withField(base, 'intervalHours', Number.NaN))
  assert.deepEqual(empty, [{ field: 'intervalHours', code: 'errNumber' }])
  const noProvider = validateDraft(withField(base, 'provider', '  '))
  assert.deepEqual(noProvider, [], 'пустое имя маршрута — автоопределение по baseURL')
  const noEntry = validateDraft(withField(base, 'entryId', '  '))
  assert.deepEqual(noEntry, [{ field: 'entryId', code: 'errEmpty' }])
})

test('валидация доменов: не-http(s) адрес, пустой список и дробные retries', () => {
  const base = defaultsDraft()
  const bad = validateDraft(withField(base, 'endpoints', ['https://ru.cheapvibecode.ru/v1', 'ftp://x']))
  assert.deepEqual(bad, [{ field: 'endpoints', code: 'errUrl' }])
  const empty = validateDraft(withField(base, 'endpoints', []))
  assert.deepEqual(empty, [{ field: 'endpoints', code: 'errEmpty' }])
  const fractional = validateDraft(withField(base, 'retries', 2.5))
  assert.deepEqual(fractional, [{ field: 'retries', code: 'errInteger' }])
  const above = validateDraft(withField(base, 'retries', 11))
  assert.deepEqual(above, [{ field: 'retries', code: 'errNumber' }])
  assert.deepEqual(validateDraft(withField(base, 'retries', 0)), [], 'ноль попыток — законное значение')
})

test('isHttpUrl принимает только http(s)', () => {
  assert.equal(isHttpUrl('https://ru.cheapvibecode.ru/idhw'), true)
  assert.equal(isHttpUrl('http://localhost:1234/x'), true)
  assert.equal(isHttpUrl('ftp://x'), false)
  assert.equal(isHttpUrl(''), false)
  assert.equal(isHttpUrl('nope'), false)
})

// ------------------------------------------------------------------ словари

test('словари en и ru совпадают по набору ключей', () => {
  const en = Object.keys(DICTIONARIES.en).sort()
  const ru = Object.keys(DICTIONARIES.ru).sort()
  assert.deepEqual(ru, en, 'ключи словарей обязаны совпадать, иначе одна локаль покажет код')
  for (const key of en) {
    assert.ok(typeof DICTIONARIES.en[key] === 'string' && DICTIONARIES.en[key].length > 0, `en.${key}`)
    assert.ok(typeof DICTIONARIES.ru[key] === 'string' && DICTIONARIES.ru[key].length > 0, `ru.${key}`)
  }
})

test('каждый ключ формы, функции и ошибки проверки есть в обоих словарях', () => {
  const keys = new Set()
  for (const field of FIELD_LIST) {
    keys.add(field.labelKey)
    keys.add(field.hintKey)
  }
  for (const item of FEATURE_ITEMS) {
    keys.add(item.labelKey)
    keys.add(item.hintKey)
  }
  for (const group of GROUPS) keys.add(group.titleKey)
  // Коды ошибок проверки: `describeErrors` переводит их тем же `t(code)`.
  for (const code of ['errNumber', 'errInteger', 'errRatio', 'errUrl', 'errEmpty', 'errSeconds', 'errMinutes']) {
    keys.add(code)
  }
  // Ключи новых блоков страницы и панели баланса.
  for (const key of [
    'endpointTitle', 'endpointNote', 'endpointCurrent', 'endpointSwitched', 'endpointUnknown',
    'endpointNone', 'endpointRoute', 'errEndpoint', 'lastRequests', 'lastModels', 'lastBalance',
    'lastModelRequest', 'noData', 'fallbackLabel', 'attemptsLabel', 'balanceDomain',
    'balanceAttempts', 'balanceFallback', 'balanceTried', 'balanceCatalogDomain',
  ]) {
    keys.add(key)
  }
  for (const key of keys) {
    assert.ok(typeof DICTIONARIES.en[key] === 'string', `en.${key} отсутствует`)
    assert.ok(typeof DICTIONARIES.ru[key] === 'string', `ru.${key} отсутствует`)
  }
})

test('поля доменов описаны и лежат в группе providers', () => {
  const byId = new Map(FIELD_LIST.map((field) => [field.id, field]))
  assert.equal(byId.has('baseURL'), false, 'поля baseURL в форме больше нет')
  assert.deepEqual(byId.get('endpoints').path, ['providers', 'endpoints'])
  assert.equal(byId.get('endpoints').kind, 'list')
  assert.deepEqual(byId.get('retries').path, ['providers', 'retries'])
  assert.equal(byId.get('retries').min, 0)
  assert.equal(byId.get('retries').max, 10)
  assert.deepEqual(byId.get('modelFallback').path, ['providers', 'modelFallback'])
  assert.equal(byId.get('modelFallback').kind, 'switch')
  for (const id of ['endpoints', 'retries', 'modelFallback']) {
    assert.equal(byId.get(id).group, 'providers', `${id} в группе доменов`)
  }
  assert.ok(GROUPS.some((group) => group.id === 'providers' && group.titleKey === 'groupDomains'))
})

// --------------------------------------------------------------- коэффициенты

test('indexPayload отбрасывает записи без id и множителя', () => {
  const index = indexPayload({
    models: [
      { id: 'a', multiplier: 1, fastMultiplier: 2, contextWindow: 128000 },
      { id: '', multiplier: 1 },
      { id: 'b' },
      { id: 'c', multiplier: 'x' },
      null,
    ],
    providers: ['cheapvibecode', '', 5],
  })
  assert.equal(index.models.size, 1)
  assert.equal(index.models.get('a').fastMultiplier, 2)
  assert.deepEqual(index.providers, ['cheapvibecode'])
})

test('indexPayload терпит пустой ответ', () => {
  const index = indexPayload(null)
  assert.equal(index.models.size, 0)
  assert.deepEqual(index.providers, [])
})

test('formatMultiplier печатает ×N и не врёт на дробях', () => {
  assert.equal(formatMultiplier(1), '×1')
  assert.equal(formatMultiplier(0.1), '×0.1')
  // Хост и клиент обязаны печатать одинаково, иначе подсказка и бейдж расходятся.
  assert.equal(formatMultiplier(0.001), '×0.001')
  assert.equal(formatMultiplier(0.0005), '×~0.001')
  assert.equal(formatMultiplier(0.125), '×0.125')
  assert.equal(formatMultiplier(1e-7), '×~0')
  assert.equal(formatMultiplier(2.5), '×2.5')
  assert.equal(formatMultiplier(10.0), '×10')
  assert.equal(formatMultiplier(Number.NaN), '')
})

test('tierOf раскладывает цены по порогам', () => {
  assert.equal(tierOf(0.1), 'cheap')
  assert.equal(tierOf(0.5), 'cheap')
  assert.equal(tierOf(1), 'mid')
  assert.equal(tierOf(2), 'pricey')
  assert.equal(tierOf(5), 'expensive')
})

test('badgeHint добавляет быстрый режим только когда разрешено', () => {
  const entry = { multiplier: 1, fastMultiplier: 2 }
  assert.equal(badgeHint(entry, true), '×1 · fast ×2')
  assert.equal(badgeHint(entry, false), '×1')
  assert.equal(badgeHint({ multiplier: 1, fastMultiplier: null }, true), '×1')
})

/** Минимальный узел DOM: только то, что используют бейджи. */
function makeNode(doc, tag = 'div') {
  return {
    ownerDocument: doc,
    tagName: tag.toUpperCase(),
    children: [],
    attrs: new Map(),
    dataset: {},
    className: '',
    title: '',
    textContent: '',
    removed: false,
    setAttribute(name, value) { this.attrs.set(name, String(value)) },
    getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null },
    appendChild(child) { child.parentNode = this; this.children.push(child); return child },
    remove() {
      this.removed = true
      if (this.parentNode) {
        const index = this.parentNode.children.indexOf(this)
        if (index >= 0) this.parentNode.children.splice(index, 1)
      }
    },
    querySelectorAll(selector) {
      const out = []
      const match = (node) => node.attrs?.has(selector.slice(1, -1)) === true
      const walk = (node) => {
        for (const child of node.children) {
          if (match(child)) out.push(child)
          walk(child)
        }
      }
      walk(this)
      return out
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null },
    closest(selector) {
      const name = selector.slice(1, -1)
      let current = this
      while (current) {
        if (current.attrs?.has(name)) return current
        current = current.parentNode
      }
      return null
    },
  }
}

/** Дерево строк моделей выбора модели. */
function makeModelTree(doc, rows) {
  const root = makeNode(doc)
  for (const row of rows) {
    const node = makeNode(doc, 'span')
    node.setAttribute('data-model-id', row.model)
    if (row.provider !== undefined) node.setAttribute('data-provider-id', row.provider)
    root.appendChild(node)
  }
  return root
}

/** Документ из одного узла: хватает для наблюдателя и поиска бейджей. */
function makeDocument() {
  const doc = {
    body: null,
    head: null,
    documentElement: null,
    createElement(tag) { return makeNode(doc, tag) },
  }
  doc.body = makeNode(doc)
  doc.head = makeNode(doc)
  doc.documentElement = doc.body
  doc.querySelectorAll = (selector) => doc.body.querySelectorAll(selector)
  doc.querySelector = (selector) => doc.body.querySelector(selector)
  return doc
}

test('decorate ставит бейдж только провайдеру каталога', () => {
  const doc = { createElement: (tag) => makeNode(doc, tag) }
  const index = indexPayload({ models: [{ id: 'glm-5.3', multiplier: 0.5 }], providers: ['cheapvibecode'] })
  const root = makeModelTree(doc, [
    { model: 'glm-5.3', provider: 'cheapvibecode' },
    { model: 'glm-5.3', provider: 'other' },
    { model: 'glm-5.3' },
  ])
  const placed = decorate(root, index, { showFast: true })
  assert.equal(placed, 1)
  const badge = root.children[0].querySelector(`[${BADGE_ATTR}]`)
  assert.ok(badge !== null)
  assert.equal(badge.textContent, '×0.5')
  assert.equal(badge.dataset.tier, 'cheap')
  assert.equal(root.children[1].querySelector(`[${BADGE_ATTR}]`), null)
  assert.equal(root.children[2].querySelector(`[${BADGE_ATTR}]`), null)
})

test('decorate идемпотентна и снимает устаревший бейдж', () => {
  const doc = { createElement: (tag) => makeNode(doc, tag) }
  const root = makeModelTree(doc, [{ model: 'a', provider: 'p' }])
  const index = indexPayload({ models: [{ id: 'a', multiplier: 2 }], providers: ['p'] })
  decorate(root, index)
  decorate(root, index)
  assert.equal(root.children[0].children.length, 1, 'second pass does not duplicate')
  const empty = indexPayload({ models: [], providers: ['p'] })
  decorate(root, empty)
  assert.equal(root.children[0].children.length, 0, 'stale badge is removed')
})

test('clearBadges снимает все бейджи', () => {
  const doc = { createElement: (tag) => makeNode(doc, tag) }
  const root = makeModelTree(doc, [{ model: 'a', provider: 'p' }])
  decorate(root, indexPayload({ models: [{ id: 'a', multiplier: 1 }], providers: ['p'] }))
  clearBadges(root)
  assert.equal(root.querySelectorAll(`[${BADGE_ATTR}]`).length, 0)
})

test('watch ставит бейджи при монтировании и снимает при остановке', () => {
  const doc = makeDocument()
  const names = makeModelTree(doc, [{ model: 'a', provider: 'p' }])
  doc.body.appendChild(names)
  const index = indexPayload({ models: [{ id: 'a', multiplier: 1 }], providers: ['p'] })
  const stop = watch(doc, () => ({ index, showFast: true }))
  assert.equal(names.children[0].children.length, 1, 'badge placed without requestAnimationFrame')
  stop()
  assert.equal(doc.querySelectorAll(`[${BADGE_ATTR}]`).length, 0)
})

// --------------------------------------------------------------------- баланс

test('позиция панели читается и пишется через localStorage', () => {
  const storage = new Map()
  const api = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  }
  assert.equal(loadPos(api), null)
  assert.equal(savePos(api, { left: 10, top: 20 }), true)
  assert.equal(storage.get(POS_KEY), '{"left":10,"top":20}')
  assert.deepEqual(loadPos(api), { left: 10, top: 20 })
  clearPos(api)
  assert.equal(loadPos(api), null)
})

test('позиция панели переживает испорченное хранилище', () => {
  const broken = {
    getItem() { throw new Error('denied') },
    setItem() { throw new Error('denied') },
    removeItem() { throw new Error('denied') },
  }
  assert.equal(loadPos(broken), null)
  assert.equal(savePos(broken, { left: 1, top: 2 }), false)
  assert.doesNotThrow(() => clearPos(broken))
  assert.equal(loadPos(null), null)
  const corrupted = { getItem: () => '{not json' }
  assert.equal(loadPos(corrupted), null)
  const wrong = { getItem: () => '{"left":"x","top":1}' }
  assert.equal(loadPos(wrong), null)
})

test('clampPos держит панель в окне', () => {
  const size = { width: 300, height: 200 }
  const viewport = { width: 1000, height: 800 }
  assert.deepEqual(clampPos({ left: 0, top: 0 }, size, viewport), { left: 8, top: 8 })
  assert.deepEqual(clampPos({ left: 5000, top: 5000 }, size, viewport), { left: 692, top: 592 })
  assert.deepEqual(clampPos({ left: 100, top: 120 }, size, viewport), { left: 100, top: 120 })
  // Окно меньше панели: позиция не уезжает в минус.
  assert.deepEqual(clampPos({ left: 50, top: 50 }, size, { width: 100, height: 100 }), { left: 8, top: 8 })
})

test('dotState различает полное, частичное и пустое чтение', () => {
  assert.equal(dotState({ busy: true, providers: [], error: '' }), 'warn')
  assert.equal(dotState({ busy: false, providers: [], error: '' }), '')
  assert.equal(dotState({ busy: false, providers: [], error: 'HTTP 404' }), 'err')
  assert.equal(dotState({ busy: false, error: '', providers: [{ balanceUnits: 1 }, { balanceUnits: 2 }] }), 'ok')
  assert.equal(dotState({ busy: false, error: '', providers: [{ balanceUnits: 1 }, { balanceUnits: null }] }), 'warn')
  assert.equal(dotState({ busy: false, error: '', providers: [{ balanceUnits: null }] }), 'err')
  assert.equal(dotState({ busy: false, error: '', providers: null }), '')
})

test('formatUnits и formatTime не падают на мусоре', () => {
  assert.equal(formatUnits(1234.5).replace(/\u00a0/g, ' '), '1 234,5')
  assert.equal(formatUnits(null), '—')
  assert.equal(formatUnits('12'), '—')
  assert.equal(formatTime(''), '')
  assert.equal(formatTime('nonsense'), '')
  assert.match(formatTime('2026-11-20T21:05:06.000Z'), /^\d{2}:\d{2}:\d{2}$/)
})

test('loadPos не спотыкается о нечисловые координаты и пустой ключ', () => {
  const empty = { getItem: () => '' }
  assert.equal(loadPos(empty), null)
  const partial = { getItem: () => '{"left":5}' }
  assert.equal(loadPos(partial), null)
})
