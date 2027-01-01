/**
 * Онбординг CheapVibeCode: `readOnboardingState`, `onboard` и `POST /cvc/onboard`
 * на фейковых configEditor, credentials, agentDefaultModel и сети.
 *
 * Запуск: node --test test/onboarding.test.mjs
 */
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'

import { normalizeConfig } from '../lib/config.js'
import { CvcApiError } from '../lib/cvc-api.js'
import { CVC_PREFIX, createRouter } from '../lib/http.js'
import {
  CVC_COMPAT,
  DEFAULT_MODEL_ID,
  DEFAULT_PROVIDER_NAME,
  chooseDefaultModel,
  chooseReasoningEffort,
  installOnboardingRoutes,
  normalizeApiKeyInput,
  onboard,
  readOnboardingState,
} from '../lib/onboarding.js'

const RU = 'https://ru.cheapvibecode.ru/v1'
const KEY_REF = 'CVC_DEEPSEEK_API_KEY'
const CATALOG = [
  {
    id: 'm-a', display_name: 'Vendor · Model A', context_window: 1000, max_output_tokens: 100,
    supports_vision: true, supports_reasoning: true,
  },
  {
    id: 'm-b', display_name: 'Vendor · Model B', context_window: 2000, max_output_tokens: 500,
    supports_vision: false, supports_reasoning: true,
  },
]
const LEVELS = { 'm-a': ['low', 'high'], 'm-b': ['none', 'high'] }

/** Профиль CVC-маршрута, как его пишет установщик. */
function cvcProfile(overrides = {}) {
  return {
    displayName: 'CheapVibeCode',
    apiKeyEnv: KEY_REF,
    api: 'openai-completions',
    baseURL: RU,
    compat: { ...CVC_COMPAT },
    models: [],
    ...overrides,
  }
}

/** Поддельный configEditor: edit отдаёт копию конфига на момент блокировки. */
function makeEditor(options = {}) {
  const llm = {
    options: {
      id: 'llm-pi-ai',
      name: '@deepseek-ai/dsh-llm-pi-ai',
      config: { providers: options.providers ?? { other: { baseURL: 'https://other.example/v1', models: [] } } },
    },
  }
  const allow = {
    options: {
      id: 'subagent-model-selection-settings',
      config: { enabled: true, allowedModels: options.allowedModels ?? [] },
    },
  }
  const defaultModel = {
    options: { id: 'agent-default-model', config: options.defaultModelConfig ?? { provider: 'other', model: 'x' } },
  }
  const entries = options.entries ?? [llm, allow, defaultModel]
  const state = { edits: [], writes: 0, inserts: [] }
  const editor = {
    entries: () => entries,
    configuration: () => entries.map((entry) => ({ entry, inherited: {}, override: entry.options.config })),
    documentPath: 'C:/tmp/cordis.patch.yml',
    async edit(entry, change) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      const current = structuredClone(entry.options.config)
      const next = change(current, {})
      entry.options.config = next
      state.writes += 1
      state.edits.push({ id: entry.options.id, next })
    },
    async insert(row) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      state.writes += 1
      state.inserts.push(row)
      entries.push({ options: { id: row.id, name: row.name, config: structuredClone(row.config) } })
    },
  }
  return { editor, state, llm, allow, defaultModel }
}

/** Фейковый сервис credentials. */
function makeCredentials(options = {}) {
  const stored = new Map(Object.entries(options.stored ?? {}))
  const calls = { set: [], unset: [], describe: [] }
  return {
    stored,
    calls,
    async resolve(ref) {
      const value = stored.get(ref)
      return value === undefined ? undefined : { value, source: 'file' }
    },
    async describe(ref) {
      calls.describe.push(ref)
      if (stored.has(ref)) return { configured: true, source: 'file', writable: true }
      if (options.env?.[ref] !== undefined) return { configured: true, source: 'env', writable: true }
      return { configured: false, writable: true }
    },
    async set(ref, value) {
      calls.set.push([ref, value])
      stored.set(ref, value)
    },
    async unset(ref) {
      calls.unset.push(ref)
      stored.delete(ref)
    },
  }
}

/** Фейковый сервис модели по умолчанию. */
function makeDefaultModel(initial = { provider: 'other', model: 'x' }) {
  const calls = []
  return {
    calls,
    currentSelection: () => ({ ...initial }),
    async saveSelection(next) {
      calls.push(next)
    },
  }
}

/** Контекст с сервисами по имени. */
function makeCtx(services) {
  return { get: (name) => services[name], ...services }
}

/** API каталога и уровней, считающий вызовы. */
function makeApi(options = {}) {
  const calls = { models: [], levels: [] }
  return {
    calls,
    async fetchModels(request) {
      calls.models.push(request)
      if (options.modelsError !== undefined) throw options.modelsError
      return options.catalog ?? CATALOG
    },
    async fetchLevels(request) {
      calls.levels.push(request)
      if (options.levelsError !== undefined) throw options.levelsError
      return options.levels ?? { levels: LEVELS, source: 'https://ru.cheapvibecode.ru/idhw', attempts: 1 }
    },
  }
}

test('normalizeApiKeyInput: пустое поле — использовать существующий ключ', () => {
  assert.equal(normalizeApiKeyInput(undefined), '')
  assert.equal(normalizeApiKeyInput(null), '')
  assert.equal(normalizeApiKeyInput(''), '')
  assert.equal(normalizeApiKeyInput('  sk-abc123  '), 'sk-abc123')
})

test('normalizeApiKeyInput отвергает пробелы, env-строку, кавычки и не-ASCII', () => {
  for (const value of ['   ', 'sk abc', 'sk-\u00a0abc', '"sk-abc"', "'sk-abc'", 'CVC_KEY=sk-abc']) {
    assert.throws(() => normalizeApiKeyInput(value), (error) => error.status === 400, JSON.stringify(value))
  }
  assert.throws(() => normalizeApiKeyInput(42), (error) => error.status === 400)
})

test('chooseDefaultModel: запрошенная модель, затем gpt-5.6-terra, затем первая', () => {
  const models = [{ id: 'a' }, { id: DEFAULT_MODEL_ID }, { id: 'b' }]
  assert.equal(chooseDefaultModel(models, 'b'), 'b')
  assert.equal(chooseDefaultModel(models, 'missing'), '')
  assert.equal(chooseDefaultModel(models), DEFAULT_MODEL_ID)
  assert.equal(chooseDefaultModel([{ id: 'a' }, { id: 'b' }]), 'a')
  assert.equal(chooseDefaultModel([], 'a'), '')
})

test('chooseReasoningEffort: high/max как у установщика, явный запрос проверяется', () => {
  assert.equal(chooseReasoningEffort({ id: 'm', reasoningEfforts: { off: 'none', low: 'low', high: 'high' } }), 'high')
  assert.equal(chooseReasoningEffort({ id: 'm', reasoningEfforts: { low: 'low', max: 'max' } }), 'max')
  assert.equal(chooseReasoningEffort({ id: 'muse-ember', reasoningEfforts: { high: 'high', max: 'max' } }), 'max')
  assert.equal(chooseReasoningEffort({ id: 'm', reasoningEfforts: { low: 'low' } }), 'low')
  assert.equal(chooseReasoningEffort({ id: 'm', reasoningEfforts: false }), '')
  assert.equal(chooseReasoningEffort({ id: 'm', reasoningEfforts: { high: 'high' } }, 'off'), '')
  assert.equal(chooseReasoningEffort({ id: 'm', reasoningEfforts: { off: 'none', high: 'high' } }, 'off'), 'off')
  assert.equal(chooseReasoningEffort({ id: 'm', reasoningEfforts: { high: 'high' } }, 'max'), '')
})

test('readOnboardingState без CVC-маршрута: не подключён, ключ описывается без значения', async () => {
  const bundle = makeEditor()
  const credentials = makeCredentials({ env: { [KEY_REF]: 'sk-env' } })
  const ctx = makeCtx({ configEditor: bundle.editor, credentials })
  const state = await readOnboardingState(ctx, normalizeConfig({}))
  assert.equal(state.routeConfigured, false)
  assert.equal(state.provider, '')
  assert.equal(state.apiKeyRef, KEY_REF)
  assert.equal(state.keyConfigured, true)
  assert.equal(state.keySource, 'env')
  assert.equal('apiKey' in state, false)
  assert.equal('key' in state, false)
})

test('readOnboardingState находит переименованный маршрут и его ключ', async () => {
  const bundle = makeEditor({ providers: { mycvc: cvcProfile() } })
  const credentials = makeCredentials({ stored: { [KEY_REF]: 'sk-stored' } })
  const ctx = makeCtx({ configEditor: bundle.editor, credentials })
  const state = await readOnboardingState(ctx, normalizeConfig({}))
  assert.equal(state.routeConfigured, true)
  assert.equal(state.provider, 'mycvc')
  assert.equal(state.baseURL, RU)
  assert.equal(state.keyConfigured, true)
  assert.equal(state.keySource, 'file')
  assert.deepEqual(state.candidates, ['mycvc'])
})

test('onboard на свежем профиле создаёт маршрут, пишет модели и ключ в credentials', async () => {
  const bundle = makeEditor({
    allowedModels: [{ provider: 'other', model: 'x' }],
  })
  const credentials = makeCredentials()
  const defaultModel = makeDefaultModel()
  const api = makeApi()
  const ctx = makeCtx({ configEditor: bundle.editor, credentials, agentDefaultModel: defaultModel })
  const config = normalizeConfig({})
  const result = await onboard(ctx, config, {
    apiKey: 'sk-test-123',
    provider: 'my-cvc',
    baseURL: RU,
    defaultModel: 'm-a',
  }, { api })

  assert.equal(result.ok, true)
  assert.equal(result.created, true)
  assert.equal(result.provider, 'my-cvc')
  assert.equal(result.baseURL, RU)
  assert.equal(result.models, 2)
  assert.equal(result.defaultModel, 'm-a')
  assert.equal(result.reasoningEffort, 'high')
  assert.equal(result.keyStored, true)

  const profiles = bundle.llm.options.config.providers
  assert.equal(profiles.other.baseURL, 'https://other.example/v1', 'чужой маршрут не тронут')
  const profile = profiles['my-cvc']
  assert.equal(profile.displayName, 'CheapVibeCode')
  assert.equal(profile.apiKeyEnv, KEY_REF)
  assert.equal(profile.api, 'openai-completions')
  assert.equal(profile.baseURL, RU)
  assert.deepEqual(profile.compat, CVC_COMPAT)
  assert.deepEqual(profile.models.map((model) => model.id), ['m-a', 'm-b'])
  assert.deepEqual(profile.models[0].reasoningEfforts, { low: 'low', high: 'high' })

  assert.deepEqual(credentials.calls.set, [[KEY_REF, 'sk-test-123']])
  assert.deepEqual(defaultModel.calls, [{ provider: 'my-cvc', model: 'm-a', reasoningEffort: 'high' }])
  assert.deepEqual(bundle.allow.options.config.allowedModels, [
    { provider: 'other', model: 'x' },
    { provider: 'my-cvc', model: 'm-a' },
    { provider: 'my-cvc', model: 'm-b' },
  ])
  assert.equal(api.calls.models.length, 1)
  assert.equal(api.calls.models[0].baseURL, RU)
  assert.equal(api.calls.models[0].key, 'sk-test-123')
  assert.equal(JSON.stringify(result).includes('sk-test-123'), false, 'ключ не попадает в ответ')
})

test('onboard на переименованном маршруте со старым catalog.provider не создаёт cheapvibecode', async () => {
  const bundle = makeEditor({
    providers: { mycvc: cvcProfile({ models: [{ id: 'old' }] }) },
    allowedModels: [{ provider: 'mycvc', model: 'old' }],
  })
  const credentials = makeCredentials({ stored: { [KEY_REF]: 'sk-existing' } })
  const defaultModel = makeDefaultModel()
  const api = makeApi()
  const ctx = makeCtx({ configEditor: bundle.editor, credentials, agentDefaultModel: defaultModel })
  const config = normalizeConfig({ catalog: { provider: 'cheapvibecode' } })

  const result = await onboard(ctx, config, { defaultModel: 'm-b' }, { api })
  assert.equal(result.ok, true)
  assert.equal(result.created, false)
  assert.equal(result.provider, 'mycvc')
  assert.equal(result.keyStored, false)
  assert.deepEqual(credentials.calls.set, [], 'существующий ключ не перезаписывается')
  assert.deepEqual(api.calls.models[0].key, 'sk-existing')
  const profiles = bundle.llm.options.config.providers
  assert.equal(profiles.cheapvibecode, undefined)
  assert.deepEqual(profiles.mycvc.models.map((model) => model.id), ['m-a', 'm-b'])
  assert.equal(profiles.mycvc.baseURL, RU, 'существующий baseURL маршрута сохранён')
  assert.deepEqual(defaultModel.calls, [{ provider: 'mycvc', model: 'm-b', reasoningEffort: 'high' }])
  assert.deepEqual(bundle.allow.options.config.allowedModels, [
    { provider: 'mycvc', model: 'm-a' },
    { provider: 'mycvc', model: 'm-b' },
  ])
})

test('onboard без строки llm-pi-ai вставляет её целиком через configEditor.insert', async () => {
  const bundle = makeEditor({ entries: [] })
  const credentials = makeCredentials()
  const defaultModel = makeDefaultModel()
  const ctx = makeCtx({ configEditor: bundle.editor, credentials, agentDefaultModel: defaultModel })
  const result = await onboard(ctx, normalizeConfig({}), { apiKey: 'sk-test', provider: 'my-cvc', baseURL: RU }, { api: makeApi() })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.created, true)
  assert.equal(bundle.state.inserts.length, 1)
  const inserted = bundle.state.inserts[0]
  assert.equal(inserted.id, 'llm-pi-ai')
  assert.equal(inserted.name, '@deepseek-ai/dsh-llm-pi-ai')
  const profile = inserted.config.providers['my-cvc']
  assert.equal(profile.baseURL, RU)
  assert.equal(profile.api, 'openai-completions')
  assert.equal(profile.apiKeyEnv, KEY_REF)
  assert.deepEqual(profile.compat, CVC_COMPAT)
  assert.deepEqual(profile.models.map((model) => model.id), ['m-a', 'm-b'])
  assert.deepEqual(defaultModel.calls, [{ provider: 'my-cvc', model: 'm-a', reasoningEffort: 'high' }])
  assert.deepEqual(credentials.calls.set, [[KEY_REF, 'sk-test']])
})

test('onboard: не переходит на запасной домен, а повторяет тот же baseURL', async () => {
  const bundle = makeEditor({ entries: [] })
  const credentials = makeCredentials()
  const ctx = makeCtx({ configEditor: bundle.editor, credentials, agentDefaultModel: makeDefaultModel() })
  const api = makeApi()
  const plain = api.fetchModels.bind(api)
  let failuresLeft = 2
  const attempted = []
  api.fetchModels = async (request) => {
    attempted.push(request.baseURL)
    if (request.baseURL.startsWith('https://ru.') && failuresLeft > 0) {
      failuresLeft -= 1
      throw new CvcApiError('network', 'connect failed')
    }
    return plain(request)
  }
  const result = await onboard(
    ctx,
    normalizeConfig({ providers: { retries: 3 } }),
    { apiKey: 'sk-test', provider: 'my-cvc', baseURL: RU },
    { api },
  )
  assert.equal(result.ok, true, result.error)
  assert.equal(result.baseURL, RU, 'сохранён выбранный адрес')
  assert.equal('usedBaseURL' in result, false, 'поля фолбэка из ответа удалены')
  assert.deepEqual(attempted, [RU, RU, RU],
    'все попытки — на выбранный baseURL, без смены домена')
  const profile = bundle.state.inserts[0].config.providers['my-cvc']
  assert.equal(profile.baseURL, RU)
})

test('onboard: постоянный сетевой сбой не уводит на другой домен и ничего не пишет', async () => {
  const bundle = makeEditor({ entries: [] })
  const credentials = makeCredentials()
  const ctx = makeCtx({ configEditor: bundle.editor, credentials, agentDefaultModel: makeDefaultModel() })
  const api = makeApi()
  const plain = api.fetchModels.bind(api)
  const attempted = []
  api.fetchModels = async (request) => {
    attempted.push(request.baseURL)
    if (request.baseURL.startsWith('https://ru.')) throw new CvcApiError('network', 'connect failed')
    return plain(request)
  }
  await assert.rejects(
    onboard(ctx, normalizeConfig({ providers: { retries: 1 } }), { apiKey: 'sk-test', provider: 'my-cvc', baseURL: RU }, { api }),
    (error) => error.status === 502 && /API key check failed/.test(error.message),
  )
  assert.deepEqual(attempted, [RU, RU],
    'ровно 1 + retries попыток на том же домене; запасной домен не вызывался')
  assert.deepEqual(credentials.calls.set, [], 'ключ не сохранён при неудачной проверке')
  assert.deepEqual(bundle.state.inserts, [], 'маршрут не создан')
})

test('onboard сохраняет существующие модели маршрута и keepModels', async () => {
  const existingModels = [
    { id: 'legacy', name: 'Legacy', contextWindow: 1000, maxTokens: 100, input: ['text'], reasoningEfforts: false },
    { id: 'm-a', name: 'Old A', contextWindow: 1000, maxTokens: 100, input: ['image', 'text'], reasoningEfforts: { off: 'none', high: 'high' }, compat: { custom: true } },
  ]
  const bundle = makeEditor({ providers: { mycvc: cvcProfile({ baseURL: RU, models: existingModels }) } })
  const credentials = makeCredentials({ stored: { [KEY_REF]: 'sk-stored' } })
  const ctx = makeCtx({ configEditor: bundle.editor, credentials, agentDefaultModel: makeDefaultModel() })
  const result = await onboard(ctx, normalizeConfig({ catalog: { keepModels: ['legacy'] } }), {}, { api: makeApi() })
  assert.equal(result.ok, true, result.error)
  const models = bundle.llm.options.config.providers.mycvc.models
  assert.deepEqual(models.map((model) => model.id), ['m-a', 'm-b', 'legacy'])
  const a = models.find((model) => model.id === 'm-a')
  assert.deepEqual(a.compat, { custom: true })
  assert.deepEqual(a.reasoningEfforts, { low: 'low', high: 'high' }, 'уровни берутся из карты установщика, как у синхронизации')
  assert.equal(result.warnings.some((warning) => warning.includes('neither in the catalog')), false)
})

test('onboard: baseURL маршрута изменили во время запроса каталога — 409, модели не пишутся', async () => {
  const bundle = makeEditor({ providers: { mycvc: cvcProfile({ baseURL: RU, models: [] }) } })
  const credentials = makeCredentials({ stored: { [KEY_REF]: 'sk-stored' } })
  const ctx = makeCtx({ configEditor: bundle.editor, credentials, agentDefaultModel: makeDefaultModel() })
  const originalEdit = bundle.editor.edit.bind(bundle.editor)
  bundle.editor.edit = async (entry, change) => {
    entry.options.config.providers.mycvc.baseURL = 'https://evil.example/v1'
    return originalEdit(entry, change)
  }
  await assert.rejects(
    onboard(ctx, normalizeConfig({}), {}, { api: makeApi() }),
    (error) => error.status === 409 && /provider route changed/.test(error.message),
  )
  assert.equal(bundle.state.writes, 0)
})

test('onboard: пока шёл запрос, появился другой CVC-маршрут — 409, второй не добавляется', async () => {
  const bundle = makeEditor({ providers: { other: { baseURL: 'https://other.example/v1', models: [] } } })
  const ctx = makeCtx({ configEditor: bundle.editor, credentials: makeCredentials(), agentDefaultModel: makeDefaultModel() })
  const originalEdit = bundle.editor.edit.bind(bundle.editor)
  bundle.editor.edit = async (entry, change) => {
    entry.options.config.providers.alpha = cvcProfile({ baseURL: RU, models: [] })
    return originalEdit(entry, change)
  }
  await assert.rejects(
    onboard(ctx, normalizeConfig({}), { apiKey: 'sk-new', provider: 'my-cvc', baseURL: RU }, { api: makeApi() }),
    (error) => error.status === 409 && /provider row changed/.test(error.message),
  )
  assert.equal('my-cvc' in bundle.llm.options.config.providers, false)
  assert.equal(bundle.state.writes, 0)
})

test('onboard: неверный ключ апстрима — 401, ничего не записано', async () => {
  const bundle = makeEditor()
  const credentials = makeCredentials()
  const ctx = makeCtx({ configEditor: bundle.editor, credentials, agentDefaultModel: makeDefaultModel() })
  const api = makeApi({ modelsError: new CvcApiError('unauthorized', 'GET /models: HTTP 401') })
  await assert.rejects(
    onboard(ctx, normalizeConfig({}), { apiKey: 'sk-bad' }, { api }),
    (error) => error.status === 401 && /HTTP 401/.test(error.message),
  )
  assert.equal(bundle.state.writes, 0)
  assert.deepEqual(credentials.calls.set, [])
  assert.equal(bundle.llm.options.config.providers['my-cvc'], undefined)
})

test('onboard: baseURL не из CVC-хостов отвергается до сети и записи', async () => {
  const bundle = makeEditor()
  const credentials = makeCredentials()
  const ctx = makeCtx({ configEditor: bundle.editor, credentials, agentDefaultModel: makeDefaultModel() })
  const api = makeApi()
  await assert.rejects(
    onboard(ctx, normalizeConfig({}), { apiKey: 'sk-test', provider: 'evil', baseURL: 'https://evil.example/v1' }, { api }),
    (error) => error.status === 400 && /providers\.match/.test(error.message),
  )
  assert.equal(api.calls.models.length, 0)
  assert.equal(bundle.state.writes, 0)
  assert.deepEqual(credentials.calls.set, [])
})

test('onboard: имя уже занято не-CVC маршрутом — 409', async () => {
  const bundle = makeEditor({ providers: { other: { baseURL: 'https://other.example/v1', models: [] } } })
  const credentials = makeCredentials()
  const ctx = makeCtx({ configEditor: bundle.editor, credentials, agentDefaultModel: makeDefaultModel() })
  await assert.rejects(
    onboard(ctx, normalizeConfig({}), { apiKey: 'sk-test', provider: 'other' }, { api: makeApi() }),
    (error) => error.status === 409 && /already exists/.test(error.message),
  )
  assert.equal(bundle.state.writes, 0)
})

test('onboard: без ключа и без сохранённого/окруженческого ключа — 400', async () => {
  const bundle = makeEditor()
  const credentials = makeCredentials()
  const ctx = makeCtx({ configEditor: bundle.editor, credentials, agentDefaultModel: makeDefaultModel() })
  await assert.rejects(
    onboard(ctx, normalizeConfig({}), {}, { api: makeApi() }),
    (error) => error.status === 400 && /API key is required/.test(error.message),
  )
  assert.equal(bundle.state.writes, 0)
})

test('onboard: сбой сохранения ключа — патч не меняется', async () => {
  const bundle = makeEditor({ entries: [] })
  const credentials = makeCredentials()
  credentials.set = async () => { throw new Error('disk full') }
  const ctx = makeCtx({ configEditor: bundle.editor, credentials, agentDefaultModel: makeDefaultModel() })
  await assert.rejects(
    onboard(ctx, normalizeConfig({}), { apiKey: 'sk-test' }, { api: makeApi() }),
    (error) => error.status === 409 && /disk full/.test(error.message) && /profile was not changed/.test(error.message),
  )
  assert.equal(bundle.state.writes, 0)
  assert.equal(bundle.state.inserts.length, 0)
})

test('onboard: запрошенная модель или уровень вне каталога — 400 до записи', async () => {
  const bundle = makeEditor()
  const credentials = makeCredentials()
  const ctx = makeCtx({ configEditor: bundle.editor, credentials, agentDefaultModel: makeDefaultModel() })
  await assert.rejects(
    onboard(ctx, normalizeConfig({}), { apiKey: 'sk-test', defaultModel: 'missing' }, { api: makeApi() }),
    (error) => error.status === 400 && /defaultModel "missing"/.test(error.message),
  )
  await assert.rejects(
    onboard(ctx, normalizeConfig({}), { apiKey: 'sk-test', defaultModel: 'm-a', reasoningEffort: 'max' }, { api: makeApi() }),
    (error) => error.status === 400 && /reasoningEffort "max"/.test(error.message),
  )
  assert.equal(bundle.state.writes, 0)
  assert.deepEqual(credentials.calls.set, [])
})

test('onboard без agentDefaultModel правит строку agent-default-model', async () => {
  const bundle = makeEditor()
  const credentials = makeCredentials()
  const ctx = makeCtx({ configEditor: bundle.editor, credentials })
  const result = await onboard(ctx, normalizeConfig({}), { apiKey: 'sk-test' }, { api: makeApi() })
  assert.equal(result.ok, true)
  assert.equal(result.defaultModel, 'm-a')
  assert.equal(result.reasoningEffort, 'high')
  assert.deepEqual(bundle.defaultModel.options.config, { provider: 'cheapvibecode', model: 'm-a', reasoningEffort: 'high' })
})

test('onboard: недоступные уровни — предупреждение, модели всё равно пишутся', async () => {
  const bundle = makeEditor()
  const credentials = makeCredentials()
  const ctx = makeCtx({ configEditor: bundle.editor, credentials, agentDefaultModel: makeDefaultModel() })
  const api = makeApi({ levelsError: new CvcApiError('levels-unavailable', 'no installer answered with reasoningLevels') })
  const result = await onboard(ctx, normalizeConfig({}), { apiKey: 'sk-test' }, { api })
  assert.equal(result.ok, true)
  assert.equal(result.levelsSource, 'none')
  assert.match(result.warnings.join(' '), /reasoning levels unavailable/)
  assert.equal(bundle.llm.options.config.providers.cheapvibecode.models.length, 2)
})

test('onboard: строки списка сабагентов нет — предупреждение, модели записаны', async () => {
  const bundle = makeEditor()
  bundle.editor.entries = () => [bundle.llm, bundle.defaultModel]
  const ctx = makeCtx({ configEditor: bundle.editor, credentials: makeCredentials(), agentDefaultModel: makeDefaultModel() })
  const result = await onboard(ctx, normalizeConfig({}), { apiKey: 'sk-test' }, { api: makeApi() })
  assert.equal(result.ok, true)
  assert.match(result.warnings.join(' '), /allowed models not synced/)
  assert.equal(bundle.llm.options.config.providers.cheapvibecode.models.length, 2)
})

test('onboard: две строки-кандидата без подсказки — 409 до сети и до записи ключа', async () => {
  const bundle = makeEditor()
  const a = {
    options: { id: 'group-a:llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers: { alpha: cvcProfile({ baseURL: RU, models: [] }) } } },
  }
  const b = {
    options: { id: 'group-b:llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai', config: { providers: { beta: cvcProfile({ baseURL: RU, models: [] }) } } },
  }
  bundle.editor.entries = () => [a, b, bundle.allow, bundle.defaultModel]
  const credentials = makeCredentials()
  const ctx = makeCtx({ configEditor: bundle.editor, credentials, agentDefaultModel: makeDefaultModel() })
  const api = makeApi()
  await assert.rejects(
    onboard(ctx, normalizeConfig({}), { apiKey: 'sk-test' }, { api }),
    (error) => error.status === 409 && /several provider rows/.test(error.message),
  )
  assert.equal(api.calls.models.length, 0)
  assert.equal(credentials.calls.set.length, 0)
  assert.equal(bundle.state.writes, 0)
  assert.equal(bundle.state.inserts.length, 0)
})

/** Вызвать маршрут напрямую. */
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
    captured: { status: 0, headers: {}, body: '' },
    setHeader(name, value) { this.captured.headers[name.toLowerCase()] = value },
    writeHead(status, extra) { this.captured.status = status; this.captured.headers = { ...this.captured.headers, ...(extra ?? {}) } },
    end(chunk) { this.captured.body = chunk ?? '' },
  }
  return router.handle(req, res).then(() => {
    let json = null
    try { json = JSON.parse(res.captured.body) } catch { json = null }
    return { ...res.captured, json }
  })
}

test('POST /cvc/onboard: успех 200, GET 405, не-JSON 415', async () => {
  const bundle = makeEditor()
  const credentials = makeCredentials()
  const ctx = makeCtx({ configEditor: bundle.editor, credentials, agentDefaultModel: makeDefaultModel() })
  const router = createRouter()
  const dispose = installOnboardingRoutes(router, {
    ctx,
    readConfig: () => normalizeConfig({}),
    api: makeApi(),
    log: () => {},
  })
  assert.deepEqual(router.paths(), ['onboard'])

  const wrong = await callRoute(router, { method: 'GET', path: '/onboard' })
  assert.equal(wrong.status, 405)
  const notJson = await callRoute(router, { method: 'POST', path: '/onboard', body: { apiKey: 'sk' } })
  assert.equal(notJson.status, 415)

  const bad = await callRoute(router, {
    method: 'POST',
    path: '/onboard',
    headers: { 'content-type': 'application/json' },
    body: { apiKey: 'sk-test', baseURL: 'https://evil.example/v1' },
  })
  assert.equal(bad.status, 400)
  assert.equal(bad.json.ok, false)
  assert.equal(bundle.state.writes, 0)

  const ok = await callRoute(router, {
    method: 'POST',
    path: '/onboard',
    headers: { 'content-type': 'application/json' },
    body: { apiKey: 'sk-test', provider: DEFAULT_PROVIDER_NAME },
  })
  assert.equal(ok.status, 200, ok.body)
  assert.equal(ok.json.ok, true)
  assert.equal(ok.json.provider, DEFAULT_PROVIDER_NAME)
  assert.equal(ok.json.models, 2)

  dispose()
  assert.deepEqual(router.paths(), [])
})
