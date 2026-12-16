/**
 * Схема конфигурации: дефолты, все поля volatile, нормализация 1.x → 2.x,
 * отказ невалидных значений, форма записанного конфига.
 *
 * Запуск: node --test test/config.test.mjs
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import z from '@deepseek-ai/schemastery'

import {
  BALANCE_MIN_REFRESH_SECONDS,
  CONFIG_GROUPS,
  Config,
  DEFAULTS,
  FEATURE_KEYS,
  LEGACY_KEYS,
  MAX_RETRIES,
  configShapeOf,
  featuresOf,
  isVolatileReference,
  normalizeConfig,
  readPluginConfig,
  sameConfig,
  stableStringify,
  unwrapReferences,
  validateConfigInput,
} from '../lib/config.js'

/** Валидировать вход тем же интерфейсом, через который Cordis получает конфиг. */
function parseConfig(raw) {
  const result = Config['~standard'].validate(raw)
  assert.equal(result.issues, undefined)
  return result.value
}

/** Путь свободного поля схемы и проверка, что оно volatile. */
function isVolatileAt(schema, path) {
  let node = schema
  for (const step of path) {
    if (node?.dict?.[step] === undefined) return false
    node = node.dict[step]
  }
  return node?.meta?.volatile === true
}

/** Все листья групп конфига как пути `['поле', 'ключ']`. */
const LEAF_PATHS = [
  ...FEATURE_KEYS.map((key) => ['features', key]),
  ...Object.keys(DEFAULTS.providers).map((key) => ['providers', key]),
  ...Object.keys(DEFAULTS.catalog).map((key) => ['catalog', key]),
  ...Object.keys(DEFAULTS.coefficients).map((key) => ['coefficients', key]),
  ...Object.keys(DEFAULTS.balance).map((key) => ['balance', key]),
]

test('схема — schemastery и все листья объявлены volatile', () => {
  assert.equal(Reflect.get(Config, Symbol.for('schemastery')), true)
  for (const path of LEAF_PATHS) {
    assert.equal(isVolatileAt(Config, path), true, `${path.join('.')} должен быть .volatile()`)
  }
})

test('каждый устаревший ключ 1.x тоже volatile и есть в схеме', () => {
  for (const key of LEGACY_KEYS) {
    assert.equal(Config.dict[key]?.meta?.volatile, true, `${key} должен быть .volatile()`)
  }
})

test('отсутствующие поля сохраняют volatile-ссылки, но не маскируют плоские ключи', () => {
  const parsed = parseConfig({})
  for (const [group, key] of LEAF_PATHS) {
    assert.equal(isVolatileReference(parsed[group][key]), true, `${group}.${key} — ссылка`)
    if (LEGACY_KEYS.includes(key)) {
      assert.equal(parsed[group][key].get(), undefined, `${group}.${key} не задан`)
    }
  }
  for (const key of LEGACY_KEYS) {
    assert.equal(isVolatileReference(parsed[key]), true, `${key} — ссылка`)
    assert.equal(parsed[key].get(), undefined, `${key} не задан`)
  }
})

test('пустой конфиг после валидации и нормализации даёт DEFAULTS', () => {
  assert.deepEqual(readPluginConfig(parseConfig({})), DEFAULTS)
})

test('DEFAULTS заморожены и не меняются рантаймом', () => {
  assert.equal(Object.isFrozen(DEFAULTS), true)
  assert.equal(Object.isFrozen(DEFAULTS.catalog), true)
  assert.equal(Object.isFrozen(DEFAULTS.providers.match), true)
  assert.equal(Object.isFrozen(DEFAULTS.providers.endpoints), true)
  assert.deepEqual([...DEFAULTS.providers.endpoints], ['https://ru.cheapvibecode.ru/v1', 'https://cheapvibecode.ru/v1'])
  assert.equal(DEFAULTS.providers.retries, 5)
  assert.equal(DEFAULTS.providers.modelFallback, true)
  assert.throws(() => {
    /** @type {any} */ (DEFAULTS).catalog.provider = 'x'
  }, TypeError)
})

test('плоский конфиг 1.x нормализуется в группы 2.x', () => {
  const legacy = {
    entryId: 'llm-pi-ai-custom',
    provider: 'myroute',
    baseURL: 'https://ru.cheapvibecode.ru/v1/',
    apiKeyEnv: 'MY_KEY',
    installerUrls: ['https://ru.cheapvibecode.ru/idhw'],
    autoSync: false,
    intervalHours: 6,
    startupDelayMs: 1000,
    minModelRatio: 0.5,
    keepModels: ['keep-me'],
    syncAllowlist: false,
    allowlistEntryId: 'my-allowlist',
    levelsCacheMinutes: 60,
    timeoutMs: 5000,
  }
  const config = readPluginConfig(parseConfig(legacy))
  assert.deepEqual(config, normalizeConfig(legacy))
  assert.deepEqual(Object.keys(config), [...CONFIG_GROUPS])
  assert.equal(config.providers.entryId, 'llm-pi-ai-custom')
  assert.equal(config.providers.baseURL, 'https://ru.cheapvibecode.ru/v1/')
  assert.equal(config.providers.apiKeyEnv, 'MY_KEY')
  assert.equal(config.providers.timeoutMs, 5000)
  assert.equal(config.catalog.provider, 'myroute')
  assert.equal(config.catalog.autoSync, false)
  assert.equal(config.catalog.intervalHours, 6)
  assert.equal(config.catalog.startupDelayMs, 1000)
  assert.equal(config.catalog.minModelRatio, 0.5)
  assert.deepEqual(config.catalog.keepModels, ['keep-me'])
  assert.deepEqual(config.catalog.installerUrls, ['https://ru.cheapvibecode.ru/idhw'])
  assert.equal(config.catalog.syncAllowlist, false)
  assert.equal(config.catalog.allowlistEntryId, 'my-allowlist')
  assert.equal(config.catalog.levelsCacheMinutes, 60)
  for (const key of LEGACY_KEYS) assert.equal(Object.hasOwn(config, key), false, `${key} не протекает наверх`)
  assert.deepEqual(readPluginConfig(parseConfig(config)), config)
})

test('в смешанном конфиге явно заданные поля 2.x важнее плоских, а отсутствующие берутся из 1.x', () => {
  const raw = {
    providers: { entryId: DEFAULTS.providers.entryId, timeoutMs: 9000 },
    catalog: { provider: DEFAULTS.catalog.provider, autoSync: false, intervalHours: 0, keepModels: [] },
    entryId: 'stale-row',
    timeoutMs: 1,
    baseURL: 'https://example.test/v1',
    provider: 'stale-route',
    autoSync: true,
    intervalHours: 12,
    keepModels: ['old-model'],
    installerUrls: ['https://example.test/installer'],
    syncAllowlist: false,
  }
  const parsed = parseConfig(raw)
  const config = readPluginConfig(parsed)
  assert.deepEqual(config, normalizeConfig(raw))
  assert.equal(config.providers.entryId, DEFAULTS.providers.entryId)
  assert.equal(config.providers.timeoutMs, 9000)
  assert.equal(config.providers.baseURL, 'https://example.test/v1')
  assert.equal(config.catalog.provider, DEFAULTS.catalog.provider)
  assert.equal(config.catalog.autoSync, false)
  assert.equal(config.catalog.intervalHours, 0)
  assert.deepEqual(config.catalog.keepModels, [])
  assert.deepEqual(config.catalog.installerUrls, ['https://example.test/installer'])
  assert.equal(config.catalog.syncAllowlist, false)
  // При упрощении явно заданные значения, даже равные DEFAULTS, должны
  // сохраниться: иначе при перечитывании победят старые плоские значения.
  assert.deepEqual(readPluginConfig(parseConfig(Config.simplify(parsed))), config)
})

test('при наличии только группы features плоские false, 0 и [] не теряются', () => {
  const raw = {
    features: { balance: false },
    autoSync: false,
    intervalHours: 0,
    startupDelayMs: 0,
    keepModels: [],
    levelsCacheMinutes: 0,
  }
  const config = readPluginConfig(parseConfig(raw))
  assert.deepEqual(config, normalizeConfig(raw))
  assert.equal(config.features.balance, false)
  assert.equal(config.catalog.autoSync, false)
  assert.equal(config.catalog.intervalHours, 0)
  assert.equal(config.catalog.startupDelayMs, 0)
  assert.deepEqual(config.catalog.keepModels, [])
  assert.equal(config.catalog.levelsCacheMinutes, 0)
})

test('volatile-ссылки читают переходы от плоских ключей к вложенным и обратно', () => {
  const legacy = { autoSync: false, intervalHours: 12, keepModels: ['old-model'] }
  const mixed = { ...legacy, catalog: { autoSync: true, intervalHours: 0, keepModels: [] } }
  const active = parseConfig(legacy)
  const before = readPluginConfig(active)
  const write = Symbol.for('cosmokit.volatile.write')

  // Loader подменяет значения, но apply продолжает читать исходные ссылки.
  for (const raw of [mixed, legacy, {}, mixed]) {
    const candidate = parseConfig(raw)
    for (const key of ['autoSync', 'intervalHours', 'keepModels']) {
      active[key][write](candidate[key].get())
      active.catalog[key][write](candidate.catalog[key].get())
    }
    assert.deepEqual(readPluginConfig(active), normalizeConfig(raw))
  }
  assert.deepEqual(before, normalizeConfig(legacy))
})

test('битые значения не бросают, а заменяются умолчаниями', () => {
  const config = normalizeConfig({
    features: { catalogSync: 'yes', coefficients: 1, balance: null },
    providers: { match: [], baseURL: 'ftp://x', timeoutMs: 0, endpoints: ['ftp://y', 42], retries: -1, modelFallback: 'yes' },
    catalog: { intervalHours: -1, minModelRatio: 5, keepModels: 'x', installerUrls: ['bad'] },
    coefficients: { refreshMinutes: 0 },
    balance: { refreshSeconds: -3 },
  })
  assert.deepEqual(config, DEFAULTS)
})

test('endpoints: мусорные адреса выбрасываются, пустой список заменяется умолчанием', () => {
  const config = normalizeConfig({ providers: { endpoints: ['https://a.example/v1', '  ', 'ftp://b', 'https://b.example/v1/'] } })
  assert.deepEqual(config.providers.endpoints, ['https://a.example/v1', 'https://b.example/v1/'])
  assert.deepEqual(normalizeConfig({ providers: { endpoints: [] } }).providers.endpoints, [...DEFAULTS.providers.endpoints])
  assert.deepEqual(normalizeConfig({ providers: { endpoints: 'https://a.example/v1' } }).providers.endpoints, [...DEFAULTS.providers.endpoints])
})

test('retries усекается в [0, MAX_RETRIES], выход за границы даёт умолчание', () => {
  assert.equal(normalizeConfig({ providers: { retries: 0 } }).providers.retries, 0)
  assert.equal(normalizeConfig({ providers: { retries: 10 } }).providers.retries, 10)
  assert.equal(normalizeConfig({ providers: { retries: 2.7 } }).providers.retries, 2)
  assert.equal(normalizeConfig({ providers: { retries: 11 } }).providers.retries, DEFAULTS.providers.retries)
  assert.equal(normalizeConfig({ providers: { retries: -2 } }).providers.retries, DEFAULTS.providers.retries)
  assert.equal(normalizeConfig({ providers: { retries: 'five' } }).providers.retries, DEFAULTS.providers.retries)
})

test('modelFallback читается только как настоящее булево', () => {
  assert.equal(normalizeConfig({ providers: { modelFallback: false } }).providers.modelFallback, false)
  assert.equal(normalizeConfig({ providers: { modelFallback: true } }).providers.modelFallback, true)
  assert.equal(normalizeConfig({ providers: { modelFallback: 'off' } }).providers.modelFallback, DEFAULTS.providers.modelFallback)
})

test('необъектный вход даёт дефолты', () => {
  for (const raw of [undefined, null, 'text', 42, []]) {
    assert.deepEqual(normalizeConfig(raw), DEFAULTS)
  }
})

test('хост-шаблоны приводятся к нижнему регистру, пустые выбрасываются', () => {
  const config = normalizeConfig({ providers: { match: ['CheapVibeCode.RU', '  ', 'alt.example'] } })
  assert.deepEqual(config.providers.match, ['cheapvibecode.ru', 'alt.example'])
})

test('refreshSeconds: 0 остаётся 0, маленькое значение поднимается до минимума', () => {
  assert.equal(normalizeConfig({ balance: { refreshSeconds: 0 } }).balance.refreshSeconds, 0)
  assert.equal(normalizeConfig({ balance: { refreshSeconds: 5 } }).balance.refreshSeconds, BALANCE_MIN_REFRESH_SECONDS)
  assert.equal(normalizeConfig({ balance: { refreshSeconds: 60 } }).balance.refreshSeconds, 60)
})

test('readPluginConfig читает объект со ссылками schemastery', () => {
  const parsed = Config({ features: { coefficients: false }, catalog: { provider: 'alt' } })
  const config = readPluginConfig(parsed)
  assert.equal(config.features.coefficients, false)
  assert.equal(config.features.catalogSync, true)
  assert.equal(config.catalog.provider, 'alt')
})

test('readPluginConfig принимает и обычный объект', () => {
  assert.deepEqual(readPluginConfig({ features: { balance: false } }).features, {
    catalogSync: true,
    coefficients: true,
    balance: false,
    domainFallback: true,
  })
})

test('domainFallback: выключение сохраняется, неверный тип даёт умолчание', () => {
  assert.equal(normalizeConfig({ features: { domainFallback: false } }).features.domainFallback, false)
  assert.equal(normalizeConfig({ features: { domainFallback: 'no' } }).features.domainFallback, true)
  assert.deepEqual(validateConfigInput({ features: { domainFallback: false } }), [])
  assert.ok(validateConfigInput({ features: { domainFallback: 'no' } }).includes('features.domainFallback: boolean required'))
})

test('isVolatileReference отличает ссылку от значения', () => {
  const parsed = Config({})
  assert.equal(isVolatileReference(parsed.features.balance), true)
  assert.equal(isVolatileReference({ get: () => 1 }), false)
  assert.equal(isVolatileReference(true), false)
  assert.equal(isVolatileReference(null), false)
})

test('unwrapReferences разворачивает вложенные ссылки', () => {
  const parsed = Config({ catalog: { keepModels: ['a', 'b'] } })
  const plain = unwrapReferences(parsed)
  assert.deepEqual(plain.catalog.keepModels, ['a', 'b'])
  assert.equal(isVolatileReference(plain.features.balance), false)
})

test('validateConfigInput принимает полный корректный конфиг', () => {
  assert.deepEqual(validateConfigInput(DEFAULTS), [])
})

test('validateConfigInput принимает частичный ввод и устаревшие ключи', () => {
  assert.deepEqual(validateConfigInput({ features: { balance: false } }), [])
  assert.deepEqual(validateConfigInput({ intervalHours: 3, provider: 'cheapvibecode' }), [])
})

test('validateConfigInput отклоняет необъектный вход', () => {
  assert.deepEqual(validateConfigInput(null), ['config: object required'])
  assert.deepEqual(validateConfigInput([1]), ['config: object required'])
})

test('validateConfigInput называет неверные поля', () => {
  const errors = validateConfigInput({
    features: { catalogSync: 'yes' },
    providers: { match: [], baseURL: 'ftp://x', entryId: '', timeoutMs: 0 },
    catalog: { intervalHours: -1, minModelRatio: 2, keepModels: [1], installerUrls: ['nope'] },
    coefficients: { refreshMinutes: 0, showFast: 'yes' },
    balance: { refreshSeconds: 5, showDelta: 1 },
  })
  const expected = [
    'features.catalogSync: boolean required',
    'providers.match: non-empty list of host names required',
    'providers.entryId: non-empty string required',
    'providers.baseURL: http(s) URL required',
    'providers.timeoutMs: number >= 1 required',
    'catalog.intervalHours: number in [0, Infinity] required',
    'catalog.minModelRatio: number in [5e-324, 1] required',
    'catalog.keepModels: list of strings required',
    'catalog.installerUrls: every item must be an http(s) URL',
    'coefficients.refreshMinutes: number >= 1 required',
    'coefficients.showFast: boolean required',
    `balance.refreshSeconds: 0 or at least ${BALANCE_MIN_REFRESH_SECONDS} required`,
    'balance.showDelta: boolean required',
  ]
  for (const message of expected) assert.ok(errors.includes(message), `ожидалось "${message}" в ${JSON.stringify(errors)}`)
})

test('validateConfigInput отклоняет пустые installerUrls и необъектную группу', () => {
  assert.ok(validateConfigInput({ catalog: { installerUrls: [] } }).includes('catalog.installerUrls: non-empty list of URLs required'))
  assert.ok(validateConfigInput({ providers: 'x' }).includes('providers: object required'))
})

test('validateConfigInput принимает корректный список доменов и retries', () => {
  assert.deepEqual(validateConfigInput({
    providers: { endpoints: ['https://ru.cheapvibecode.ru/v1', 'https://cheapvibecode.ru/v1'], retries: 0, modelFallback: false },
  }), [])
})

test('validateConfigInput называет неверные endpoints, retries и modelFallback', () => {
  assert.ok(validateConfigInput({ providers: { endpoints: [] } }).includes('providers.endpoints: non-empty list of URLs required'))
  assert.ok(validateConfigInput({ providers: { endpoints: 'https://a.example' } }).includes('providers.endpoints: non-empty list of URLs required'))
  assert.ok(validateConfigInput({ providers: { endpoints: ['ftp://a'] } }).includes('providers.endpoints: every item must be an http(s) URL'))
  assert.ok(validateConfigInput({ providers: { retries: 2.5 } }).includes(`providers.retries: integer in [0, ${MAX_RETRIES}] required`))
  assert.ok(validateConfigInput({ providers: { retries: 11 } }).includes(`providers.retries: integer in [0, ${MAX_RETRIES}] required`))
  assert.ok(validateConfigInput({ providers: { retries: -1 } }).includes(`providers.retries: integer in [0, ${MAX_RETRIES}] required`))
  assert.ok(validateConfigInput({ providers: { modelFallback: 'yes' } }).includes('providers.modelFallback: boolean required'))
})

test('configShapeOf: только плоские ключи — legacy, группы — v2', () => {
  assert.equal(configShapeOf({ entryId: 'llm-pi-ai', intervalHours: 1 }), 'legacy')
  assert.equal(configShapeOf({ features: { balance: false } }), 'v2')
  assert.equal(configShapeOf({ entryId: 'llm-pi-ai', features: {} }), 'v2')
  assert.equal(configShapeOf({}), 'v2')
  assert.equal(configShapeOf(undefined), 'v2')
})

test('stableStringify не зависит от порядка ключей', () => {
  assert.equal(stableStringify({ a: 1, b: [1, 2] }), stableStringify({ b: [1, 2], a: 1 }))
  assert.notEqual(stableStringify({ a: 1 }), stableStringify({ a: 2 }))
  assert.equal(sameConfig({ a: [1] }, { a: [1] }), true)
  assert.equal(sameConfig(DEFAULTS, normalizeConfig({})), true)
})

test('featuresOf отдаёт все четыре переключателя', () => {
  const features = featuresOf(normalizeConfig({ features: { coefficients: false } }))
  assert.deepEqual(features, { catalogSync: true, coefficients: false, balance: true, domainFallback: true })
  assert.deepEqual(Object.keys(features), [...FEATURE_KEYS])
})

test('Config с неверным типом бросает ValidationError', () => {
  assert.throws(() => Config({ features: { balance: 'yes' } }), z.ValidationError)
})
