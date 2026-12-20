/**
 * Состояние плагина и запись конфигурации через `configEditor`.
 *
 * `GET /cvc/state` — единственная точка, из которой страница настроек узнаёт
 * действующий конфиг, форму записанного патча, состояние последнего прогона и
 * путь к файлу. `PUT /cvc/config` пишет через `configEditor.edit()`: он
 * сохраняет комментарии и чужие строки, валидирует значение и сериализует
 * запись с другими правками профиля. Сброс к умолчаниям удаляет
 * переопределение, а не записывает копию умолчаний.
 *
 * `POST /cvc/endpoint` тем же путём меняет один `baseURL` маршрута
 * `catalog.provider` в строке провайдеров: домены CVC падают независимо, и
 * переключать их одной кнопкой быстрее, чем править патч руками. Чужие поля
 * маршрута и чужие маршруты не трогаются.
 *
 * @module cvc-catalog-sync-plugin/lib/state
 */
import { configShapeOf, normalizeConfig, sameConfig, validateConfigInput } from './config.js'
import { sameEndpoint } from './fallback.js'
import { HttpError, isJsonRequest, methodNotAllowed, readJsonBody, sendJson } from './http.js'
import { readOnboardingState } from './onboarding.js'
import {
  findEditableRow,
  findProviderRow,
  resolveCatalogTarget,
  rowIdMatches,
  sameRow,
  snapshotRow,
} from './providers.js'

/** Префикс маршрутов состояния. */
export const STATE_PATH = 'state'

/** Префикс записи конфига. */
export const CONFIG_PATH = 'config'

/** Префикс переключения домена CheapVibeCode. */
export const ENDPOINT_PATH = 'endpoint'

/** Обычный объект, не массив и не null. */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Прочитать необязательный источник состояния, не роняя маршрут.
 *
 * Снимок баланса и отчёт перехватчика модели — диагностика: их отсутствие
 * отдаётся как `null`, а падение их чтения не должно превращать `/cvc/state`
 * в 500 и оставлять пользователя без страницы настроек.
 *
 * @param {(() => Record<string, unknown> | null) | undefined} read
 * @returns {Record<string, unknown> | null}
 */
function safeRead(read) {
  if (typeof read !== 'function') return null
  try {
    const value = read()
    return isPlainObject(value) ? value : null
  } catch {
    return null
  }
}

/**
 * Совпадает ли id строки с ожидаемым, включая group-префикс.
 * @param {unknown} candidate
 * @param {string} rowId
 * @returns {boolean}
 */
export function rowMatches(candidate, rowId) {
  return rowIdMatches(candidate, rowId)
}

/**
 * Слои конфигурации строки плагина: то, что записано в патче, и то, что лежит
 * под ним (бандл и умолчания схемы).
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {string} rowId
 * @returns {{ entry: any, inherited: Record<string, any>, override: Record<string, any>, active: boolean, documentPath: string }}
 */
export function readLayers(ctx, rowId) {
  const editor = ctx.get?.('configEditor') ?? ctx.configEditor
  const empty = { entry: undefined, inherited: {}, override: {}, active: false, documentPath: '' }
  if (editor === null || typeof editor !== 'object') return empty
  let configuration = []
  if (typeof editor.configuration === 'function') {
    try {
      configuration = editor.configuration() ?? []
    } catch {
      return empty
    }
  }
  const entry = findEditableEntry(ctx, rowId)
  const row = entry === undefined ? undefined : configuration.find((candidate) => candidate?.entry === entry)
  if (row === undefined) return { ...empty, entry, documentPath: String(editor.documentPath ?? '') }
  return {
    entry: row.entry,
    inherited: isPlainObject(row.inherited) ? row.inherited : {},
    override: isPlainObject(row.override) ? row.override : {},
    active: true,
    documentPath: String(editor.documentPath ?? ''),
  }
}

/**
 * Найти активную строку плагина для записи.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {string} rowId
 * @returns {any}
 */
export function findEditableEntry(ctx, rowId) {
  const own = ctx.fiber?.entry
  if (own === undefined) return findEditableRow(ctx, rowId)
  const editor = ctx.get?.('configEditor') ?? ctx.configEditor
  try {
    return rowMatches(own.options?.id, rowId) && editor?.entries?.().includes(own) ? own : undefined
  } catch {
    return undefined
  }
}

/**
 * Маленький реестр последнего прогона и статуса для `/cvc/state`.
 * @param {{ now?: () => string }} [options]
 */
export function createStateStore(options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => new Date().toISOString()
  /** @type {unknown} */
  let lastRun = null
  let running = false
  let error = ''
  return {
    get lastRun() {
      return lastRun
    },
    /** Запомнить итог прогона каталога. */
    setLastRun(value) {
      lastRun = value
      error = ''
    },
    /** Отметить, что прогон идёт. */
    setRunning(value) {
      running = value === true
    },
    /** Запомнить последнюю ошибку хоста. */
    setError(message) {
      error = typeof message === 'string' ? message : ''
      running = false
    },
    /** Сводка для ответа маршрута. */
    snapshot() {
      return { ok: error.length === 0, at: now(), running, error }
    },
    /** Сбросить всё (для тестов и повторной инициализации). */
    reset() {
      lastRun = null
      running = false
      error = ''
    },
  }
}

/**
 * Данные переключателя доменов для `GET /cvc/state`.
 *
 * `currentBaseURL` — фактический адрес маршрута `catalog.provider` из
 * профильного патча, а не `providers.baseURL` плагина: последний в запросах не
 * участвует и показывать его как действующий было бы обманом. Недоступный
 * профиль даёт пустую строку, а не исключение.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {ReturnType<typeof normalizeConfig>} config
 * @returns {{ provider: string, currentBaseURL: string, endpoints: string[], retries: number }}
 */
export function readEndpointState(ctx, config) {
  let currentBaseURL = ''
  let provider = ''
  try {
    const entry = findProviderRow(ctx, config.providers.entryId, config)
    const selection = resolveCatalogTarget(entry, config)
    if (selection.target !== undefined) {
      currentBaseURL = typeof selection.target.route.baseURL === 'string' ? selection.target.route.baseURL : ''
      provider = selection.target.route.provider
    }
  } catch {
    currentBaseURL = ''
  }
  return {
    provider,
    currentBaseURL,
    endpoints: [...config.providers.endpoints],
    retries: config.providers.retries,
  }
}

/**
 * Действующее «сырое» значение конфига строки.
 *
 * В DSH переопределение заменяет конфиг целиком, а не сливается с ним, поэтому
 * форма записи (`legacy` или `v2`) определяется именно по этому значению.
 *
 * @param {ReturnType<typeof readLayers>} layers
 * @returns {unknown}
 */
export function effectiveRawConfig(layers) {
  if (layers?.entry !== undefined) return layers.entry.options?.config
  if (Object.keys(layers?.override ?? {}).length > 0) return layers.override
  return layers?.inherited
}

/**
 * Собрать ответ `GET /cvc/state`.
 *
 * `endpoint`, `lastBalance` и `lastModelRequest` необязательны: их отсутствие
 * означает «данных нет», и страница показывает нейтральную надпись вместо
 * выдуманного домена.
 *
 * @param {{
 *   version: string,
 *   rowId: string,
 *   config: ReturnType<typeof normalizeConfig>,
 *   store: ReturnType<typeof createStateStore>,
 *   layers: ReturnType<typeof readLayers>,
 *   endpoint?: Record<string, unknown> | null,
 *   lastBalance?: Record<string, unknown> | null,
 *   lastModelRequest?: Record<string, unknown> | null,
 *   onboarding?: Record<string, unknown> | null,
 * }} input
 * @returns {Record<string, unknown>}
 */
export function buildState(input) {
  const { version, rowId, config, store, layers } = input
  return {
    version,
    features: config.features,
    config,
    configShape: configShapeOf(effectiveRawConfig(layers)),
    status: store.snapshot(),
    lastRun: store.lastRun,
    patchPath: layers.documentPath,
    rowId,
    endpoint: isPlainObject(input.endpoint) ? input.endpoint : null,
    lastBalance: isPlainObject(input.lastBalance) ? input.lastBalance : null,
    lastModelRequest: isPlainObject(input.lastModelRequest) ? input.lastModelRequest : null,
    onboarding: isPlainObject(input.onboarding) ? input.onboarding : null,
  }
}

/**
 * Записать конфиг в строку плагина.
 *
 * Если нормализованное значение равно умолчаниям — вернуть слой ниже
 * (`inherited`): `configEditor.edit` в этом случае удаляет переопределение.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {string} rowId
 * @param {ReturnType<typeof normalizeConfig>} next
 * @param {() => boolean} [isActive]
 * @returns {Promise<void>}
 */
export async function writeConfig(ctx, rowId, next, isActive = () => true) {
  if (!isActive()) throw new HttpError(409, 'plugin configuration was reloaded; refresh and try again')
  const editor = ctx.get?.('configEditor') ?? ctx.configEditor
  if (editor === null || typeof editor !== 'object' || typeof editor.edit !== 'function') {
    throw new HttpError(409, 'configuration cannot be saved in this profile: configEditor is unavailable')
  }
  const row = snapshotRow(findEditableEntry(ctx, rowId))
  if (row === undefined) {
    throw new HttpError(409, `row "${rowId}" is not active; enable the bundle first`)
  }
  const resetToDefaults = sameConfig(next, normalizeConfig({}))
  await editor.edit(row.entry, (_current, inherited) => {
    if (!isActive() || !sameRow(row, snapshotRow(findEditableEntry(ctx, rowId)))) {
      throw new HttpError(409, 'plugin configuration was reloaded; refresh and try again')
    }
    return resetToDefaults ? inherited : next
  })
}

/**
 * Переключить `baseURL` маршрута `catalog.provider` на один из доменов CVC.
 *
 * Запись идёт тем же `configEditor.edit()`, что и конфиг плагина: комментарии и
 * чужие строки сохраняются, а в самом маршруте меняется только `baseURL`.
 * Значение обязано присутствовать в `providers.endpoints` — иначе любой, кто
 * добрался до маршрута, мог бы увести ключ на произвольный хост.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {ReturnType<typeof normalizeConfig>} config
 * @param {unknown} requested — `baseURL` из тела запроса.
 * @param {() => boolean} [isActive]
 * @returns {Promise<string>} записанный адрес.
 */
export async function switchEndpoint(ctx, config, requested, isActive = () => true) {
  if (!isActive()) throw new HttpError(409, 'plugin configuration was reloaded; refresh and try again')
  const wanted = typeof requested === 'string' ? requested.trim() : ''
  const endpoints = [...config.providers.endpoints]
  // Сравнение с нормализацией хвостового слэша: кнопка шлёт адрес как в списке.
  const match = wanted.length > 0 ? endpoints.find((item) => sameEndpoint(item, wanted)) : undefined
  if (match === undefined) {
    throw new HttpError(400, `baseURL must be one of providers.endpoints: ${endpoints.join(', ')}`)
  }
  const editor = ctx.get?.('configEditor') ?? ctx.configEditor
  if (editor === null || typeof editor !== 'object' || typeof editor.edit !== 'function') {
    throw new HttpError(409, 'endpoint cannot be saved in this profile: configEditor is unavailable')
  }
  const entry = findProviderRow(ctx, config.providers.entryId, config)
  const selection = resolveCatalogTarget(entry, config)
  const target = selection.target
  if (target === undefined) {
    throw new HttpError(
      409,
      `provider route is not available or is ambiguous in "${config.providers.entryId}": ${selection.error}`,
    )
  }
  const provider = target.route.provider
  const row = snapshotRow(target.row.entry)
  await editor.edit(row.entry, (current) => {
    if (!isActive() || !sameRow(row, snapshotRow(findProviderRow(ctx, config.providers.entryId, config)))) {
      throw new HttpError(409, 'provider route was reloaded; refresh and try again')
    }
    const providers = isPlainObject(current?.providers) ? /** @type {Record<string, any>} */ (current).providers : null
    const profile = providers === null ? undefined : providers[provider]
    if (!isPlainObject(profile)) {
      throw new HttpError(409, `provider route "${provider}" is no longer present in "${config.providers.entryId}"`)
    }
    return { ...current, providers: { ...providers, [provider]: { ...profile, baseURL: match } } }
  })
  return match
}

/**
 * Зарегистрировать маршруты состояния.
 *
 * @param {ReturnType<import('./http.js').createRouter>} router
 * @param {{
 *   ctx: import('@deepseek-ai/cordis').Context,
 *   rowId: string,
 *   version: string,
 *   readConfig: () => ReturnType<typeof normalizeConfig>,
 *   store: ReturnType<typeof createStateStore>,
 *   readLastBalance?: () => Record<string, unknown> | null,
 *   readLastModelRequest?: () => Record<string, unknown> | null,
 *   onEndpointChange?: (baseURL: string) => void,
 * }} deps
 * @returns {() => void}
 */
export function installStateRoutes(router, deps) {
  const disposers = []
  let active = true

  disposers.push(router.register(STATE_PATH, async (req, res) => {
    if (String(req.method ?? 'GET').toUpperCase() !== 'GET') {
      methodNotAllowed(res, ['GET'])
      return
    }
    const config = deps.readConfig()
    const onboarding = await readOnboardingState(deps.ctx, config)
    if (!active) return
    sendJson(res, 200, buildState({
      version: deps.version,
      rowId: deps.rowId,
      config,
      store: deps.store,
      layers: readLayers(deps.ctx, deps.rowId),
      endpoint: readEndpointState(deps.ctx, config),
      lastBalance: safeRead(deps.readLastBalance),
      lastModelRequest: safeRead(deps.readLastModelRequest),
      onboarding,
    }))
  }))

  disposers.push(router.register(ENDPOINT_PATH, async (req, res) => {
    if (String(req.method ?? 'GET').toUpperCase() !== 'POST') {
      methodNotAllowed(res, ['POST'])
      return
    }
    if (!isJsonRequest(req)) {
      sendJson(res, 415, { error: 'content-type: application/json required' })
      return
    }
    let body
    try {
      body = await readJsonBody(req)
    } catch (error) {
      if (error instanceof HttpError) {
        sendJson(res, error.status, { error: error.message })
        return
      }
      throw error
    }
    const requested = isPlainObject(body) ? /** @type {any} */ (body).baseURL : undefined
    const baseURL = await switchEndpoint(deps.ctx, deps.readConfig(), requested, () => active)
    if (!active) {
      sendJson(res, 409, { error: 'plugin configuration was reloaded; refresh to see the new endpoint' })
      return
    }
    // Кэш каталога обязан увидеть новый адрес: иначе следующий запрос уйдёт
    // на прежний домен, и переключение ничего не даст.
    if (typeof deps.onEndpointChange === 'function') deps.onEndpointChange(baseURL)
    const config = deps.readConfig()
    const onboarding = await readOnboardingState(deps.ctx, config)
    sendJson(res, 200, {
      ok: true,
      config,
      features: config.features,
      endpoint: readEndpointState(deps.ctx, config),
      lastBalance: safeRead(deps.readLastBalance),
      lastModelRequest: safeRead(deps.readLastModelRequest),
      onboarding,
    })
  }))

  disposers.push(router.register(CONFIG_PATH, async (req, res) => {
    if (String(req.method ?? 'GET').toUpperCase() !== 'PUT') {
      methodNotAllowed(res, ['PUT'])
      return
    }
    let body
    try {
      body = await readJsonBody(req)
    } catch (error) {
      if (error instanceof HttpError) {
        sendJson(res, error.status, { error: error.message })
        return
      }
      throw error
    }
    const raw = isPlainObject(body) && isPlainObject(body.config) ? body.config : body
    const errors = validateConfigInput(raw)
    if (errors.length > 0) {
      sendJson(res, 400, { error: 'invalid config', fields: errors })
      return
    }
    await writeConfig(deps.ctx, deps.rowId, normalizeConfig(raw), () => active)
    if (!active) {
      sendJson(res, 409, { error: 'plugin configuration was reloaded; refresh to see the saved settings' })
      return
    }
    // ConfigEditor resolves after Loader reconciliation; report what is running,
    // not the requested defaults (which may have removed the override).
    const config = deps.readConfig()
    const onboarding = await readOnboardingState(deps.ctx, config)
    // Блок доменов возвращается свежим: сохранение могло изменить
    // `providers.endpoints` или `providers.retries`, и без этого кнопки
    // переключателя остались бы на прежнем списке до перезагрузки страницы.
    // `configShape` — тоже: запись groups-конфига обязана снять legacy-подсказку.
    sendJson(res, 200, {
      ok: true,
      config,
      features: config.features,
      configShape: configShapeOf(effectiveRawConfig(readLayers(deps.ctx, deps.rowId))),
      endpoint: readEndpointState(deps.ctx, config),
      lastBalance: safeRead(deps.readLastBalance),
      lastModelRequest: safeRead(deps.readLastModelRequest),
      onboarding,
    })
  }))

  return () => {
    active = false
    for (const dispose of disposers.reverse()) {
      if (typeof dispose === 'function') dispose()
    }
  }
}
