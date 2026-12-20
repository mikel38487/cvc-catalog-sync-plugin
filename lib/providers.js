/**
 * Маршруты провайдеров CheapVibeCode в профильном патче.
 *
 * Провайдер узнаётся по `baseURL` из строки `llm-pi-ai`, а не по имени:
 * пользователь вправе назвать маршрут как угодно. Хосты сравниваются с
 * hostname URL, а не подстрокой: `cheapvibecode.ru.evil.com` и
 * `notcheapvibecode.ru` не должны получать ключ и запросы.
 *
 * @module cvc-catalog-sync-plugin/lib/providers
 */

/** Пакет, чья строка патча держит маршруты провайдеров. */
export const LLM_ENTRY_NAME = '@deepseek-ai/dsh-llm-pi-ai'

/**
 * Имя хоста `https`-адреса в нижнем регистре.
 *
 * Только `https`: по этому адресу уходит ключ, и `http` не должен совпадать с
 * шаблоном даже при опечатке в конфигурации.
 * @param {unknown} baseURL
 * @returns {string} имя хоста или пустая строка.
 */
export function hostOf(baseURL) {
  if (typeof baseURL !== 'string' || baseURL.trim().length === 0) return ''
  try {
    const url = new URL(baseURL.trim())
    if (url.protocol !== 'https:') return ''
    return url.hostname.toLowerCase()
  } catch {
    return ''
  }
}

/**
 * Совпадает ли hostname с шаблоном хоста.
 *
 * Шаблон `cheapvibecode.ru` покрывает сам хост и его поддомены
 * (`ru.cheapvibecode.ru`), но не строки, где он лишь часть другого хоста.
 * @param {string} host — hostname в нижнем регистре.
 * @param {string} pattern — шаблон хоста из `providers.match`.
 * @returns {boolean}
 */
export function hostMatches(host, pattern) {
  if (typeof host !== 'string' || host.length === 0) return false
  if (typeof pattern !== 'string') return false
  const actual = host.trim().toLowerCase()
  const wanted = pattern.trim().toLowerCase().replace(/^\.+/, '')
  if (actual.length === 0 || wanted.length === 0) return false
  return actual === wanted || actual.endsWith(`.${wanted}`)
}

/**
 * Принадлежит ли `baseURL` одному из разрешённых хостов.
 * @param {unknown} baseURL
 * @param {readonly string[]} patterns
 * @returns {boolean}
 */
export function matchesProvider(baseURL, patterns) {
  if (!Array.isArray(patterns) || patterns.length === 0) return false
  const host = hostOf(baseURL)
  return host.length > 0 && patterns.some((pattern) => hostMatches(host, pattern))
}

/**
 * Совпадает ли id строки с ожидаемым, в том числе с group-префиксом.
 *
 * Строка внутри include-группы получает id вида `include:llm-pi-ai`, поэтому
 * точное сравнение недостаточно.
 * @param {unknown} candidate
 * @param {string} wanted
 * @returns {boolean}
 */
export function rowIdMatches(candidate, wanted) {
  return candidate === wanted || (typeof candidate === 'string' && candidate.endsWith(`:${wanted}`))
}

/**
 * Объект провайдеров из строки патча.
 * @param {{ options?: { config?: unknown } } | undefined} entry
 * @returns {Record<string, any>}
 */
function providersOf(entry) {
  const config = entry?.options?.config
  if (config === null || typeof config !== 'object') return {}
  const providers = /** @type {{ providers?: unknown }} */ (config).providers
  return providers !== null && typeof providers === 'object' && !Array.isArray(providers)
    ? /** @type {Record<string, any>} */ (providers)
    : {}
}

/**
 * Найти строку, которая объявляет маршруты провайдеров.
 *
 * Три попытки, как в прежних плагинах: id строки, имя пакета адаптера и id с
 * group-префиксом. Кандидат принимается, только когда реально несёт
 * `providers`: строка-дубль с `config: {}` не должна заканчивать поиск.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {string} entryId
 * @returns {{ entry?: any, notes: string[] }}
 */
export function findProviderEntry(ctx, entryId) {
  const notes = []
  const editor = ctx.get?.('configEditor') ?? ctx.configEditor
  if (editor === null || typeof editor !== 'object' || typeof editor.entries !== 'function') {
    return { notes: ['configEditor service is unavailable: provider routes cannot be discovered'] }
  }
  let entries
  try {
    entries = editor.entries() ?? []
  } catch (error) {
    return { notes: [`configEditor entries are unreadable: ${messageOf(error)}`] }
  }
  const wanted = typeof entryId === 'string' && entryId.trim().length > 0 ? entryId.trim() : 'llm-pi-ai'
  // Все кандидаты, а не первый попавшийся: строка-дубль с `config: {}` может
  // стоять в патче раньше настоящей, и `find` по id закончил бы поиск на ней.
  const candidates = [
    ...entries.filter((entry) => entry?.options?.id === wanted),
    ...entries.filter((entry) => entry?.options?.name === LLM_ENTRY_NAME),
    ...entries.filter((entry) => rowIdMatches(entry?.options?.id, wanted)),
  ]
  for (const candidate of candidates) {
    if (Object.keys(providersOf(candidate)).length > 0) return { entry: candidate, notes }
  }
  notes.push(`profile entry "${wanted}" has no provider routes`)
  return { notes }
}

/**
 * Сообщение ошибки без предположения о её типе.
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** Описать маршрут из конкретной строки и снимка её raw-конфига. */
function describeRoute(entry, config, provider, profile) {
  if (profile === null || typeof profile !== 'object' || Array.isArray(profile)) return undefined
  if (!matchesProvider(profile.baseURL, config?.providers?.match)) return undefined
  return {
    provider,
    displayName: typeof profile.displayName === 'string' && profile.displayName.trim().length > 0
      ? profile.displayName.trim()
      : provider,
    baseURL: profile.baseURL.trim(),
    apiKeyEnv: typeof profile.apiKeyEnv === 'string' ? profile.apiKeyEnv.trim() : '',
    api: typeof profile.api === 'string' ? profile.api : '',
    models: Array.isArray(profile.models) ? profile.models : [],
    entryId: typeof entry.options?.id === 'string' ? entry.options.id : config.providers.entryId,
  }
}

/** Все маршруты CheapVibeCode из уже выбранной строки. */
export function routesFromEntry(entry, config) {
  return Object.entries(providersOf(entry))
    .map(([provider, profile]) => describeRoute(entry, config, provider, profile))
    .filter((route) => route !== undefined)
}

/** Все маршруты CheapVibeCode; для функций, которые не пишут каталог. */
export function resolveRoutes(ctx, config) {
  const { entry } = findProviderEntry(ctx, config?.providers?.entryId)
  return routesFromEntry(entry, config)
}

/** Точный id строки или единственное совпадение внутри группы; без поиска по пакету. */
export function findEditableRow(ctx, wanted) {
  const editor = ctx.get?.('configEditor') ?? ctx.configEditor
  let entries
  try {
    entries = editor?.entries?.() ?? []
  } catch {
    return undefined
  }
  const exact = entries.filter((entry) => entry?.options?.id === wanted)
  if (exact.length > 0) return exact.length === 1 ? exact[0] : undefined
  const scoped = entries.filter((entry) => rowIdMatches(entry?.options?.id, wanted))
  return scoped.length === 1 ? scoped[0] : undefined
}

/**
 * Все различные строки профиля, которые реально несут `providers`: точный
 * `providers.entryId`, совпадение с include-суффиксом группы и строки с именем
 * пакета `@deepseek-ai/dsh-llm-pi-ai`. Строки без `providers` (например,
 * пустая декларация из dsh-base) сюда не входят.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {string} entryId
 * @returns {any[]}
 */
export function providerRowCandidates(ctx, entryId) {
  const editor = ctx.get?.('configEditor') ?? ctx.configEditor
  let entries
  try {
    entries = editor?.entries?.() ?? []
  } catch {
    return []
  }
  const wanted = typeof entryId === 'string' && entryId.trim().length > 0 ? entryId.trim() : 'llm-pi-ai'
  const rows = []
  const seen = new Set()
  const add = (entry) => {
    if (entry === undefined || entry === null || seen.has(entry)) return
    if (Object.keys(providersOf(entry)).length === 0) return
    seen.add(entry)
    rows.push(entry)
  }
  for (const entry of entries) if (entry?.options?.id === wanted) add(entry)
  for (const entry of entries) if (rowIdMatches(entry?.options?.id, wanted)) add(entry)
  for (const entry of entries) if (entry?.options?.name === LLM_ENTRY_NAME) add(entry)
  return rows
}

/**
 * Строка провайдеров для записи.
 *
 * Если строк с `providers` несколько, выбор делает подсказка `catalog.provider`
 * (строка, где есть названный маршрут) или единственная строка, где реально
 * есть CVC-маршрут по `providers.match`. Иначе — неоднозначность (`undefined`):
 * первую попавшуюся строку брать нельзя. Пустая декларативная строка без
 * `providers` — законная цель онбординга, когда строк с маршрутами нет вовсе.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {string} entryId
 * @param {ReturnType<import('./config.js').normalizeConfig>} [config]
 * @returns {any | undefined}
 */
export function findProviderRow(ctx, entryId, config) {
  const rows = providerRowCandidates(ctx, entryId)
  if (rows.length === 0) return findEditableRow(ctx, entryId)
  if (rows.length === 1) return rows[0]
  const hint = typeof config?.catalog?.provider === 'string' ? config.catalog.provider.trim() : ''
  if (hint.length > 0) {
    const named = rows.filter((row) => Object.hasOwn(providersOf(row), hint))
    if (named.length === 1) return named[0]
    if (named.length > 1) return undefined
  }
  if (config !== undefined) {
    const withCvc = rows.filter((row) => routesFromEntry(row, config).length > 0)
    if (withCvc.length === 1) return withCvc[0]
  }
  return undefined
}

/** Loader может переиспользовать Entry при смене владельца или пакета. */
export function snapshotRow(entry) {
  if (entry === undefined) return undefined
  return { entry, id: entry.id ?? entry.options?.id, owner: entry.parent, pluginName: entry.options?.name }
}

export function sameRow(left, right) {
  return left === right || (left !== undefined && right !== undefined
    && left.entry === right.entry && left.id === right.id
    && left.owner === right.owner && left.pluginName === right.pluginName)
}

/** Точный маршрут каталога. Может перечитать профиль из колбэка `edit`. */
export function catalogTarget(entry, config, provider, rawConfig = entry?.options?.config) {
  const profiles = rawConfig?.providers
  if (entry === undefined || entry.disabled === true || profiles === null || typeof profiles !== 'object'
    || Array.isArray(profiles) || !Object.hasOwn(profiles, provider)) return undefined
  const profile = profiles[provider]
  const route = describeRoute(entry, config, provider, profile)
  if (route === undefined) return undefined
  const overrides = profile.modelOverrides
  const hasOverrides = overrides !== null && typeof overrides === 'object' && !Array.isArray(overrides)
    && Object.keys(overrides).length > 0
  return { row: snapshotRow(entry), route, keyRef: apiKeyFor(route, config), hasOverrides }
}

/**
 * Найти маршрут, который получает каталог моделей.
 *
 * `catalog.provider` — только подсказка по имени. Если провайдер переименован,
 * маршрут ищется по `baseURL` среди совпадающих с `providers.match`: это
 * главный признак CheapVibeCode. Явно названный маршрут, который существует,
 * но не подходит по `baseURL`, не подменяется молча другим — это ошибка
 * конфигурации. При нескольких подходящих маршрутах без подсказки выбор
 * неоднозначен: писать каталог наугад в один из них нельзя.
 *
 * @param {any} entry — строка llm-pi-ai (может отсутствовать).
 * @param {any} config — нормализованный конфиг плагина.
 * @returns {{
 *   route: ReturnType<typeof routesFromEntry>[number] | undefined,
 *   candidates: string[],
 *   hint: string,
 *   reason: 'named' | 'single' | 'ambiguous' | 'none' | 'not-cvc',
 *   error: string,
 * }}
 */
export function resolveCatalogRoute(entry, config) {
  const hint = typeof config?.catalog?.provider === 'string' ? config.catalog.provider.trim() : ''
  const entryId = typeof entry?.options?.id === 'string' && entry.options.id.length > 0
    ? entry.options.id
    : (typeof config?.providers?.entryId === 'string' ? config.providers.entryId : 'llm-pi-ai')
  const patterns = Array.isArray(config?.providers?.match) ? config.providers.match : []
  const routes = routesFromEntry(entry, config)
  const candidates = routes.map((route) => route.provider)

  if (hint.length > 0) {
    const named = routes.find((route) => route.provider === hint)
    if (named !== undefined) return { route: named, candidates, hint, reason: 'named', error: '' }
    const profiles = providersOf(entry)
    if (Object.hasOwn(profiles, hint)) {
      const profile = profiles[hint]
      const baseURL = typeof profile?.baseURL === 'string' ? profile.baseURL.trim() : ''
      return {
        route: undefined,
        candidates,
        hint,
        reason: 'not-cvc',
        error: `provider route "${hint}" is not a CVC route: its baseURL "${baseURL}" does not match providers.match (${patterns.join(', ') || 'empty'})`,
      }
    }
  }

  if (routes.length === 1) return { route: routes[0], candidates, hint, reason: 'single', error: '' }
  if (routes.length === 0) {
    return {
      route: undefined,
      candidates,
      hint,
      reason: 'none',
      error: `no CVC provider route found in "${entryId}" by baseURL (providers.match: ${patterns.join(', ') || 'empty'})`,
    }
  }
  return {
    route: undefined,
    candidates,
    hint,
    reason: 'ambiguous',
    error: `several CVC provider routes match providers.match in "${entryId}": ${candidates.join(', ')}; set catalog.provider to one of them`,
  }
}

/**
 * Цель записи каталога: разрешённый маршрут плюс проверенная привязка к строке.
 *
 * @param {any} entry — строка llm-pi-ai, найденная для редактирования.
 * @param {any} config — нормализованный конфиг плагина.
 * @returns {ReturnType<typeof resolveCatalogRoute> & { target: ReturnType<typeof catalogTarget> }}
 */
export function resolveCatalogTarget(entry, config) {
  const resolution = resolveCatalogRoute(entry, config)
  if (resolution.route === undefined) return { ...resolution, target: undefined }
  const target = catalogTarget(entry, config, resolution.route.provider)
  if (target === undefined) {
    return {
      ...resolution,
      route: undefined,
      target: undefined,
      reason: 'not-editable',
      error: `provider route "${resolution.route.provider}" is not editable in "${config?.providers?.entryId ?? 'llm-pi-ai'}"`
        + ' (the provider row is disabled or unavailable)',
    }
  }
  return { ...resolution, target }
}

/** Сравнить источник и цель записи, не сравнивая сам список моделей. */
export function sameCatalogTarget(left, right) {
  if (left === right) return true
  return left !== undefined && right !== undefined && sameRow(left.row, right.row)
    && left.route.provider === right.route.provider && left.route.baseURL === right.route.baseURL
    && left.route.api === right.route.api && left.keyRef === right.keyRef
}

/**
 * Имя переменной/записи ключа для маршрута: своё имя важнее общего.
 * @param {{ apiKeyEnv?: string } | undefined} route
 * @param {{ providers: { apiKeyEnv: string } }} config
 * @returns {string}
 */
export function apiKeyFor(route, config) {
  const own = typeof route?.apiKeyEnv === 'string' ? route.apiKeyEnv.trim() : ''
  return own.length > 0 ? own : config.providers.apiKeyEnv
}

/**
 * Разрешить ссылку на ключ через сервис credentials.
 *
 * Значение остаётся на хосте: наружу уходит только факт «ключ есть/нет».
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {string} ref
 * @returns {Promise<string>} ключ или пустая строка, если он не настроен.
 */
export async function resolveKey(ctx, ref) {
  if (typeof ref !== 'string' || ref.trim().length === 0) return ''
  const credentials = ctx.get?.('credentials') ?? ctx.credentials
  if (credentials === null || typeof credentials !== 'object' || typeof credentials.resolve !== 'function') return ''
  try {
    const hit = await credentials.resolve(ref.trim())
    return typeof hit?.value === 'string' ? hit.value : ''
  } catch {
    return ''
  }
}

/**
 * Маршрут по ключу провайдера; если ключа нет — первый найденный.
 * @param {Array<{ provider: string }>} routes
 * @param {string} provider
 * @returns {{ provider: string } | undefined}
 */
export function pickRoute(routes, provider) {
  const wanted = typeof provider === 'string' ? provider.trim() : ''
  return routes.find((route) => route.provider === wanted) ?? routes[0]
}
