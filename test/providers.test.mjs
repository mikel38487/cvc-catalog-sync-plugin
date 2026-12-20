/**
 * Поиск маршрутов CheapVibeCode и разрешение ключа.
 *
 * Запуск: node --test test/providers.test.mjs
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { normalizeConfig } from '../lib/config.js'
import {
  LLM_ENTRY_NAME,
  apiKeyFor,
  findProviderEntry,
  findProviderRow,
  hostMatches,
  hostOf,
  matchesProvider,
  pickRoute,
  resolveCatalogRoute,
  resolveCatalogTarget,
  resolveKey,
  resolveRoutes,
  rowIdMatches,
} from '../lib/providers.js'

/** Контекст с поддельным configEditor и credentials. */
function makeCtx({ entries = [], credentials } = {}) {
  const services = {
    configEditor: { entries: () => entries, configuration: () => [], documentPath: 'C:/tmp/patch.yml' },
    ...(credentials === undefined ? {} : { credentials }),
  }
  return { get: (name) => services[name] }
}

/** Строка llm-pi-ai с маршрутами. */
function llmRow(providers, id = 'llm-pi-ai') {
  return { options: { id, name: LLM_ENTRY_NAME, config: { providers } } }
}

const CVC = {
  displayName: 'CheapVibeCode',
  apiKeyEnv: 'CVC_DEEPSEEK_API_KEY',
  api: 'openai-completions',
  baseURL: 'https://ru.cheapvibecode.ru/v1',
  models: [{ id: 'm1' }],
}

test('hostOf берёт hostname https-адреса в нижнем регистре', () => {
  assert.equal(hostOf('https://RU.CheapVibeCode.ru/v1'), 'ru.cheapvibecode.ru')
  assert.equal(hostOf('https://cheapvibecode.ru'), 'cheapvibecode.ru')
})

test('hostOf отвергает не-https, мусор и пустое', () => {
  assert.equal(hostOf('http://ru.cheapvibecode.ru/v1'), '')
  assert.equal(hostOf('not a url'), '')
  assert.equal(hostOf(''), '')
  assert.equal(hostOf(undefined), '')
})

test('hostMatches покрывает сам хост и его поддомены', () => {
  assert.equal(hostMatches('cheapvibecode.ru', 'cheapvibecode.ru'), true)
  assert.equal(hostMatches('ru.cheapvibecode.ru', 'cheapvibecode.ru'), true)
  assert.equal(hostMatches('api.RU.CheapVibeCode.ru', 'cheapvibecode.ru'), true)
})

test('hostMatches не пускает подстроки соседних хостов', () => {
  assert.equal(hostMatches('cheapvibecode.ru.evil.com', 'cheapvibecode.ru'), false)
  assert.equal(hostMatches('notcheapvibecode.ru', 'cheapvibecode.ru'), false)
  assert.equal(hostMatches('evilcheapvibecode.ru', 'cheapvibecode.ru'), false)
  assert.equal(hostMatches('ru.cheapvibecode.ru', '.cheapvibecode.ru'), true)
  assert.equal(hostMatches('x', ''), false)
})

test('matchesProvider сравнивает hostname, а не подстроку', () => {
  assert.equal(matchesProvider('https://ru.cheapvibecode.ru/v1', ['cheapvibecode.ru']), true)
  assert.equal(matchesProvider('https://cheapvibecode.ru.evil.com/v1', ['cheapvibecode.ru']), false)
  assert.equal(matchesProvider('http://ru.cheapvibecode.ru/v1', ['cheapvibecode.ru']), false)
  assert.equal(matchesProvider('https://ru.cheapvibecode.ru/v1', []), false)
})

test('rowIdMatches узнаёт строку внутри include-группы', () => {
  assert.equal(rowIdMatches('llm-pi-ai', 'llm-pi-ai'), true)
  assert.equal(rowIdMatches('include:llm-pi-ai', 'llm-pi-ai'), true)
  assert.equal(rowIdMatches('llm-pi-ai:extra', 'llm-pi-ai'), false)
  assert.equal(rowIdMatches(undefined, 'llm-pi-ai'), false)
})

test('resolveRoutes отдаёт только маршруты CheapVibeCode', () => {
  const ctx = makeCtx({
    entries: [llmRow({
      cheapvibecode: CVC,
      funpay: { displayName: 'FunPay', baseURL: 'https://funpay.example/v1', apiKeyEnv: 'FP_KEY' },
    })],
  })
  const routes = resolveRoutes(ctx, normalizeConfig({}))
  assert.equal(routes.length, 1)
  assert.deepEqual(routes[0], {
    provider: 'cheapvibecode',
    displayName: 'CheapVibeCode',
    baseURL: 'https://ru.cheapvibecode.ru/v1',
    apiKeyEnv: 'CVC_DEEPSEEK_API_KEY',
    api: 'openai-completions',
    models: [{ id: 'm1' }],
    entryId: 'llm-pi-ai',
  })
})

test('resolveRoutes находит строку по имени пакета при чужом id', () => {
  const ctx = makeCtx({
    entries: [
      { options: { id: 'other', name: 'other-plugin', config: { providers: { x: { baseURL: 'https://cheapvibecode.ru' } } } } },
      llmRow({ cheapvibecode: CVC }, 'include:llm-pi-ai'),
    ],
  })
  const routes = resolveRoutes(ctx, normalizeConfig({}))
  assert.equal(routes.length, 1)
  assert.equal(routes[0].entryId, 'include:llm-pi-ai')
})

test('resolveRoutes уважает entryId из конфига', () => {
  const ctx = makeCtx({
    entries: [
      llmRow({ cheapvibecode: CVC }),
      llmRow({ second: { ...CVC, baseURL: 'https://alt.cheapvibecode.ru/v1' } }, 'llm-second'),
    ],
  })
  const routes = resolveRoutes(ctx, normalizeConfig({ providers: { entryId: 'llm-second' } }))
  assert.deepEqual(routes.map((route) => route.provider), ['second'])
})

test('resolveRoutes уважает providers.match', () => {
  const ctx = makeCtx({ entries: [llmRow({ cheapvibecode: CVC, alt: { baseURL: 'https://alt.example/v1' } })] })
  const routes = resolveRoutes(ctx, normalizeConfig({ providers: { match: ['alt.example'] } }))
  assert.deepEqual(routes.map((route) => route.provider), ['alt'])
})

test('resolveRoutes пуст без configEditor и без строки', () => {
  assert.deepEqual(resolveRoutes({ get: () => undefined }, normalizeConfig({})), [])
  const ctx = makeCtx({ entries: [] })
  assert.deepEqual(resolveRoutes(ctx, normalizeConfig({})), [])
})

test('resolveRoutes не принимает строку-дубль без providers', () => {
  const ctx = makeCtx({
    entries: [
      { options: { id: 'llm-pi-ai', name: LLM_ENTRY_NAME, config: {} } },
      llmRow({ cheapvibecode: CVC }),
    ],
  })
  const routes = resolveRoutes(ctx, normalizeConfig({}))
  assert.equal(routes.length, 1)
})

test('displayName по умолчанию — id маршрута', () => {
  const ctx = makeCtx({ entries: [llmRow({ route1: { baseURL: 'https://cheapvibecode.ru/v1' } })] })
  assert.equal(resolveRoutes(ctx, normalizeConfig({}))[0].displayName, 'route1')
})

test('findProviderEntry сообщает причину, когда строки нет', () => {
  const missing = findProviderEntry({}, 'llm-pi-ai')
  assert.equal(missing.entry, undefined)
  assert.match(missing.notes.join(' '), /configEditor/)
  const empty = findProviderEntry(makeCtx({ entries: [] }), 'llm-pi-ai')
  assert.match(empty.notes.join(' '), /no provider routes/)
})

test('findProviderRow: пустая строка llm-pi-ai не прячет переименованную строку с маршрутами', () => {
  const empty = { options: { id: 'llm-pi-ai', name: LLM_ENTRY_NAME, config: {} } }
  const renamed = llmRow({ mycvc: CVC }, 'my-llm')
  assert.equal(findProviderRow(makeCtx({ entries: [empty, renamed] }), 'llm-pi-ai'), renamed)
  assert.equal(findProviderRow(makeCtx({ entries: [empty] }), 'llm-pi-ai'), empty, 'пустая строка — цель онбординга')
})

test('findProviderRow: две строки с маршрутами — неоднозначность, а не первая попавшаяся', () => {
  const a = llmRow({ alpha: CVC }, 'group-a:llm-pi-ai')
  const b = llmRow({ beta: CVC }, 'group-b:llm-pi-ai')
  assert.equal(findProviderRow(makeCtx({ entries: [a, b] }), 'llm-pi-ai'), undefined)
  assert.equal(findProviderRow(makeCtx({ entries: [a, b] }), 'llm-pi-ai', normalizeConfig({})), undefined)
  const exact = llmRow({ alpha: CVC })
  const named = llmRow({ beta: CVC }, 'my-llm')
  assert.equal(findProviderRow(makeCtx({ entries: [exact, named] }), 'llm-pi-ai'), undefined)
})

test('findProviderRow: из двух строк выбирается та, где реально есть CVC-маршрут', () => {
  const other = llmRow({ other: { baseURL: 'https://other.example/v1', models: [] } })
  const cvc = llmRow({ mycvc: CVC }, 'my-llm')
  const ctx = makeCtx({ entries: [other, cvc] })
  assert.equal(findProviderRow(ctx, 'llm-pi-ai', normalizeConfig({})), cvc)
  const hint = normalizeConfig({ catalog: { provider: 'other' } })
  assert.equal(findProviderRow(ctx, 'llm-pi-ai', hint), other, 'подсказка на не-CVC маршрут выбирает его строку, а не чужую')
})

test('apiKeyFor: своё имя важнее общего', () => {
  const config = normalizeConfig({ providers: { apiKeyEnv: 'GLOBAL_KEY' } })
  assert.equal(apiKeyFor({ apiKeyEnv: 'OWN_KEY' }, config), 'OWN_KEY')
  assert.equal(apiKeyFor({ apiKeyEnv: '' }, config), 'GLOBAL_KEY')
  assert.equal(apiKeyFor(undefined, config), 'GLOBAL_KEY')
})

test('pickRoute находит маршрут по имени или берёт первый', () => {
  const routes = [{ provider: 'a' }, { provider: 'b' }]
  assert.equal(pickRoute(routes, 'b').provider, 'b')
  assert.equal(pickRoute(routes, 'missing').provider, 'a')
  assert.equal(pickRoute([], 'a'), undefined)
})

test('resolveCatalogRoute: подсказка по имени, если маршрут — CVC', () => {
  const ctx = makeCtx({ entries: [llmRow({ mycvc: CVC, other: { baseURL: 'https://other.example/v1' } })] })
  const entry = ctx.get('configEditor').entries()[0]
  const config = normalizeConfig({ catalog: { provider: 'mycvc' } })
  const resolved = resolveCatalogRoute(entry, config)
  assert.equal(resolved.reason, 'named')
  assert.equal(resolved.route.provider, 'mycvc')
  assert.deepEqual(resolved.candidates, ['mycvc'])
  assert.equal(resolved.error, '')
})

test('resolveCatalogRoute: переименованный единственный маршрут находится по baseURL', () => {
  const ctx = makeCtx({ entries: [llmRow({ mycvc: CVC, other: { baseURL: 'https://other.example/v1' } })] })
  const entry = ctx.get('configEditor').entries()[0]
  for (const provider of ['', 'cheapvibecode']) {
    const resolved = resolveCatalogRoute(entry, normalizeConfig({ catalog: { provider } }))
    assert.equal(resolved.reason, 'single', `hint="${provider}"`)
    assert.equal(resolved.route.provider, 'mycvc')
    assert.equal(resolved.error, '')
  }
})

test('resolveCatalogRoute: несколько CVC-маршрутов без подсказки — ambiguous', () => {
  const ctx = makeCtx({
    entries: [llmRow({ a: CVC, b: { ...CVC, baseURL: 'https://cheapvibecode.ru/v1' } })],
  })
  const entry = ctx.get('configEditor').entries()[0]
  const resolved = resolveCatalogRoute(entry, normalizeConfig({}))
  assert.equal(resolved.route, undefined)
  assert.equal(resolved.reason, 'ambiguous')
  assert.deepEqual(resolved.candidates, ['a', 'b'])
  assert.match(resolved.error, /several CVC provider routes/)
  assert.match(resolved.error, /set catalog\.provider/)
})

test('resolveCatalogRoute: подсказка выбирает один из нескольких CVC-маршрутов', () => {
  const ctx = makeCtx({
    entries: [llmRow({ a: CVC, b: { ...CVC, baseURL: 'https://cheapvibecode.ru/v1' } })],
  })
  const entry = ctx.get('configEditor').entries()[0]
  const resolved = resolveCatalogRoute(entry, normalizeConfig({ catalog: { provider: 'b' } }))
  assert.equal(resolved.reason, 'named')
  assert.equal(resolved.route.provider, 'b')
})

test('resolveCatalogRoute: нет CVC-маршрутов — none с перечнем providers.match', () => {
  const ctx = makeCtx({ entries: [llmRow({ other: { baseURL: 'https://other.example/v1' } })] })
  const entry = ctx.get('configEditor').entries()[0]
  const resolved = resolveCatalogRoute(entry, normalizeConfig({}))
  assert.equal(resolved.route, undefined)
  assert.equal(resolved.reason, 'none')
  assert.match(resolved.error, /no CVC provider route found in "llm-pi-ai" by baseURL/)
  assert.match(resolved.error, /cheapvibecode\.ru/)
})

test('resolveCatalogRoute: подсказка на существующий не-CVC маршрут — not-cvc', () => {
  const ctx = makeCtx({ entries: [llmRow({ mycvc: CVC, other: { baseURL: 'https://other.example/v1' } })] })
  const entry = ctx.get('configEditor').entries()[0]
  const resolved = resolveCatalogRoute(entry, normalizeConfig({ catalog: { provider: 'other' } }))
  assert.equal(resolved.route, undefined)
  assert.equal(resolved.reason, 'not-cvc')
  assert.match(resolved.error, /provider route "other" is not a CVC route/)
  assert.match(resolved.error, /https:\/\/other\.example\/v1/)
})

test('resolveCatalogTarget: цель для переименованного маршрута и отсутствие цели без него', () => {
  const ctx = makeCtx({ entries: [llmRow({ mycvc: CVC })] })
  const entry = ctx.get('configEditor').entries()[0]
  const found = resolveCatalogTarget(entry, normalizeConfig({}))
  assert.equal(found.route.provider, 'mycvc')
  assert.equal(found.target.route.provider, 'mycvc')
  assert.equal(found.target.route.baseURL, CVC.baseURL)
  const missing = resolveCatalogTarget(undefined, normalizeConfig({}))
  assert.equal(missing.target, undefined)
  assert.equal(missing.reason, 'none')
})

test('resolveKey отдаёт значение из credentials', async () => {
  const ctx = makeCtx({ credentials: { resolve: async (ref) => ({ value: `key-for-${ref}` }) } })
  assert.equal(await resolveKey(ctx, 'CVC_DEEPSEEK_API_KEY'), 'key-for-CVC_DEEPSEEK_API_KEY')
})

test('resolveKey молчит, когда сервиса нет, ссылка пуста или resolve бросает', async () => {
  assert.equal(await resolveKey(makeCtx({}), 'KEY'), '')
  const throwing = makeCtx({ credentials: { resolve: async () => { throw new Error('boom') } } })
  assert.equal(await resolveKey(throwing, 'KEY'), '')
  const noValue = makeCtx({ credentials: { resolve: async () => ({ value: 42 }) } })
  assert.equal(await resolveKey(noValue, 'KEY'), '')
  const withKey = makeCtx({ credentials: { resolve: async () => ({ value: 'v' }) } })
  assert.equal(await resolveKey(withKey, '  '), '')
})
