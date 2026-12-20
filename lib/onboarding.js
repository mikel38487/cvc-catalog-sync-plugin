/**
 * Онбординг CheapVibeCode: подключить DSH к CVC без ручной правки патча.
 *
 * Один POST `/cvc/onboard` делает всю начальную настройку:
 *
 * 1. проверяет ключ запросом каталога (`GET {baseURL}/models`);
 * 2. находит существующий CVC-маршрут по `baseURL` (или создаёт новый
 *    профиль провайдера в строке `llm-pi-ai`, если маршрута ещё нет);
 * 3. собирает `models` по каталогу и карте уровней установщика, пишет их через
 *    `configEditor.edit()` вместе с `baseURL`, `api`, `compat`;
 * 4. сохраняет ключ в `ctx.credentials` (в патч он не попадает);
 * 5. выбирает модель по умолчанию (`agentDefaultModel.saveSelection`) и
 *    синхронизирует `allowedModels` сабагентов.
 *
 * Ключ живёт только в памяти запроса: в ответ, лог и патч он не попадает.
 * Если ключ уже настроен в окружении или хранилище, его можно не вводить —
 * онбординг возьмёт его через `credentials.resolve`.
 *
 * @module cvc-catalog-sync-plugin/lib/onboarding
 */
import { buildModels, planAllowlist } from './catalog-build.js'
import { CvcApiError, fetchLevels, fetchModels } from './cvc-api.js'
import { endpointCandidates, mirrorInstallerUrls, withEndpointFallback } from './fallback.js'
import { HttpError, isJsonRequest, methodNotAllowed, readJsonBody, sendJson } from './http.js'
import {
  apiKeyFor,
  catalogTarget,
  findEditableRow,
  findProviderRow,
  matchesProvider,
  providerRowCandidates,
  resolveCatalogRoute,
  resolveKey,
  sameCatalogTarget,
  sameRow,
  snapshotRow,
} from './providers.js'

/** Путь маршрута онбординга в таблице каркаса. */
export const ONBOARD_PATH = 'onboard'

/** Имя маршрута по умолчанию, если в профиле ещё нет CVC-провайдера. */
export const DEFAULT_PROVIDER_NAME = 'cheapvibecode'

/** Модель, которую установщик CVC выбирает по умолчанию (если она есть в каталоге). */
export const DEFAULT_MODEL_ID = 'gpt-5.6-terra'

/** Имя записи ключа по умолчанию. */
export const DEFAULT_KEY_REF = 'CVC_DEEPSEEK_API_KEY'

/** `compat`-блок из официального установщика CVC (idhw/idhl). */
export const CVC_COMPAT = Object.freeze({
  supportsStore: false,
  supportsDeveloperRole: true,
  supportsReasoningEffort: true,
  supportsUsageInStreaming: true,
  maxTokensField: 'max_completion_tokens',
  supportsStrictMode: true,
})

/** Имя маршрута, которое принимает штатный UI DSH для нового провайдера. */
const PROVIDER_NAME_PATTERN = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

/** Имя ссылки на ключ (`credentialRef` в DSH). */
const KEY_REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Печатные ASCII без пробела — то, что можно отправить в заголовке Authorization. */
const API_KEY_PATTERN = /^[\x21-\x7E]+$/

/** Строка, которая выглядит как `NAME=value` из env-файла, а не как ключ. */
const ENV_LINE_PATTERN = /^[A-Z][A-Z0-9_]*=[^=]/

/** Обычный объект, не массив и не null. */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Текст ошибки без предположения о её типе. */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Ошибка апстрима → HTTP-статус для ответа онбординга.
 * @param {unknown} error
 * @returns {number}
 */
function upstreamStatus(error) {
  const code = /** @type {any} */ (error)?.code
  if (code === 'no-key' || code === 'invalid-base-url' || code === 'aborted') return 400
  if (code === 'unauthorized') return 401
  return 502
}

/**
 * Проверить и нормализовать введённый ключ.
 *
 * Пустое поле — «использовать уже настроенный ключ», а не ошибка. Пробелы,
 * непечатаемые символы, кавычки и строка `NAME=value` отвергаются с понятным
 * текстом: это самые частые ошибки вставки.
 *
 * @param {unknown} value
 * @returns {string} ключ или пустая строка.
 */
export function normalizeApiKeyInput(value) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new HttpError(400, 'apiKey must be a string')
  if (value.length === 0) return ''
  const trimmed = value.trim()
  if (trimmed.length === 0) throw new HttpError(400, 'apiKey is blank')
  if (!API_KEY_PATTERN.test(trimmed)) {
    throw new HttpError(400, 'apiKey contains characters that cannot be sent in an HTTP header')
  }
  if (ENV_LINE_PATTERN.test(trimmed)) {
    throw new HttpError(400, 'apiKey looks like a NAME=value line; paste only the key value')
  }
  const first = trimmed[0]
  if ((first === '"' || first === "'" || first === '`') && trimmed.length > 1 && trimmed.endsWith(first)) {
    throw new HttpError(400, 'apiKey is wrapped in quotes; paste only the key value')
  }
  return trimmed
}

/**
 * Выбрать модель по умолчанию среди собранных моделей.
 *
 * @param {Array<Record<string, unknown>>} models
 * @param {unknown} [requested]
 * @returns {string} id модели или пустая строка, если запрошенной нет в каталоге.
 */
export function chooseDefaultModel(models, requested) {
  const ids = Array.isArray(models)
    ? models.map((model) => (typeof model?.id === 'string' ? model.id : '')).filter((id) => id.length > 0)
    : []
  const wanted = typeof requested === 'string' ? requested.trim() : ''
  if (wanted.length > 0) return ids.includes(wanted) ? wanted : ''
  if (ids.includes(DEFAULT_MODEL_ID)) return DEFAULT_MODEL_ID
  return ids[0] ?? ''
}

/**
 * Выбрать уровень рассуждений для модели.
 *
 * Без явного запроса повторяет предпочтения установщика CVC: `high`, затем
 * `max` (у `muse-ember` — `max`, затем `high`), иначе первый доступный уровень
 * кроме `off`. Явно запрошенный уровень обязан быть ключом `reasoningEfforts`
 * этой модели.
 *
 * @param {Record<string, any>} model
 * @param {unknown} [requested]
 * @returns {string} уровень или пустая строка, если он недоступен/не нужен.
 */
export function chooseReasoningEffort(model, requested) {
  const efforts = model?.reasoningEfforts
  if (!isPlainObject(efforts)) return ''
  const keys = Object.keys(efforts)
  const wanted = typeof requested === 'string' ? requested.trim() : ''
  if (wanted.length > 0) return keys.includes(wanted) ? wanted : ''
  const available = keys.filter((key) => key !== 'off')
  const preferred = model?.id === 'muse-ember' ? ['max', 'high'] : ['high', 'max']
  return preferred.find((level) => available.includes(level)) ?? available[0] ?? ''
}

/**
 * Статус подключения CVC для страницы настроек.
 *
 * Никогда не возвращает значение ключа: только факт «настроен», источник и
 * признак записи. `credentials.describe` — sanctioned-способ это узнать.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {ReturnType<import('./config.js').normalizeConfig>} config
 * @returns {Promise<{
 *   routeConfigured: boolean,
 *   provider: string,
 *   baseURL: string,
 *   apiKeyRef: string,
 *   keyConfigured: boolean,
 *   keySource: string,
 *   keyWritable: boolean,
 *   candidates: string[],
 *   hint: string,
 * }>}
 */
export async function readOnboardingState(ctx, config) {
  /** @type {Record<string, any>} */
  const state = {
    routeConfigured: false,
    provider: '',
    baseURL: '',
    apiKeyRef: '',
    keyConfigured: false,
    keySource: '',
    keyWritable: false,
    candidates: [],
    hint: '',
  }
  try {
    const entry = findProviderRow(ctx, config.providers.entryId, config)
    const selection = resolveCatalogRoute(entry, config)
    state.candidates = [...selection.candidates]
    state.hint = selection.hint
    if (selection.route !== undefined) {
      state.routeConfigured = true
      state.provider = selection.route.provider
      state.baseURL = selection.route.baseURL
      state.apiKeyRef = apiKeyFor(selection.route, config)
    }
  } catch {
    // Диагностика не должна ронять страницу настроек.
  }
  if (state.apiKeyRef.length === 0) state.apiKeyRef = config.providers.apiKeyEnv
  if (state.apiKeyRef.length > 0) {
    const credentials = ctx.get?.('credentials') ?? ctx.credentials
    if (credentials !== null && typeof credentials === 'object' && typeof credentials.describe === 'function') {
      try {
        const info = await credentials.describe(state.apiKeyRef)
        state.keyConfigured = info?.configured === true
        state.keySource = typeof info?.source === 'string' ? info.source : ''
        state.keyWritable = info?.writable === true
      } catch {
        // Нет сервиса/описание недоступно — ключ считается ненастроенным.
      }
    }
  }
  return state
}

/**
 * Прочитать поле строки из тела запроса.
 * @param {Record<string, any>} input
 * @param {string} name
 * @returns {string}
 */
function textInput(input, name) {
  const value = input[name]
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new HttpError(400, `${name} must be a string`)
  return value.trim()
}

/**
 * Подключить CheapVibeCode к текущему профилю.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {ReturnType<import('./config.js').normalizeConfig>} config
 * @param {Record<string, any>} input — `apiKey`, `provider`, `baseURL`, `defaultModel`, `reasoningEffort`, `setDefault`.
 * @param {{ api?: { fetchModels: typeof fetchModels, fetchLevels: typeof fetchLevels }, log?: (level: string, message: string) => void, signal?: AbortSignal }} [deps]
 * @returns {Promise<Record<string, any>>}
 */
export async function onboard(ctx, config, input = {}, deps = {}) {
  if (!isPlainObject(input)) throw new HttpError(400, 'request body must be a JSON object')
  const api = deps.api ?? { fetchModels, fetchLevels }
  const log = typeof deps.log === 'function' ? deps.log : () => {}
  const signal = deps.signal

  const editor = ctx.get?.('configEditor') ?? ctx.configEditor
  if (editor === null || typeof editor !== 'object'
    || (typeof editor.edit !== 'function' && typeof editor.insert !== 'function')) {
    throw new HttpError(409, 'configuration cannot be saved in this profile: configEditor is unavailable')
  }

  // Штатная композиция DSH объявляет строку llm-pi-ai (в dsh-base) без
  // providers: её достаточно отредактировать. Если строки нет вовсе (урезанный
  // профиль), онбординг вставляет её целиком через configEditor.insert.
  const candidates = providerRowCandidates(ctx, config.providers.entryId)
  const row = findProviderRow(ctx, config.providers.entryId, config)
  if (row === undefined && candidates.length > 0) {
    const ids = candidates.map((entry) => entry?.options?.id ?? '?').join(', ')
    throw new HttpError(409, `several provider rows in the profile carry routes (${ids}); onboarding will not choose between them`)
  }
  const inserting = row === undefined
  if (inserting && typeof editor.insert !== 'function') {
    throw new HttpError(409, `profile entry "${config.providers.entryId}" is not available or is ambiguous`)
  }
  if (row !== undefined && row.disabled === true) {
    throw new HttpError(409, `profile entry "${config.providers.entryId}" is disabled`)
  }

  const resolution = inserting
    ? { route: undefined, candidates: [], hint: '', reason: 'none', error: '' }
    : resolveCatalogRoute(row, config)
  if (resolution.reason === 'ambiguous' || resolution.reason === 'not-cvc') {
    throw new HttpError(409, resolution.error)
  }

  const existing = resolution.route
  let provider = existing?.provider ?? ''
  let baseURL = existing?.baseURL ?? ''
  let keyRef = existing === undefined ? config.providers.apiKeyEnv : apiKeyFor(existing, config)
  let target = null

  if (existing !== undefined) {
    target = catalogTarget(row, config, existing.provider)
    if (target === undefined) {
      throw new HttpError(409, `provider route "${existing.provider}" is not editable in "${config.providers.entryId}"`)
    }
    if (target.hasOverrides) {
      throw new HttpError(409, `provider route "${existing.provider}" uses modelOverrides; onboarding will not replace its models`)
    }
  } else {
    const requestedName = textInput(input, 'provider') || DEFAULT_PROVIDER_NAME
    if (!PROVIDER_NAME_PATTERN.test(requestedName)) {
      throw new HttpError(400, `provider must match ${String(PROVIDER_NAME_PATTERN)} (for example "cheapvibecode" or "my-cvc")`)
    }
    const rawProfiles = !inserting && isPlainObject(row.options?.config?.providers) ? row.options.config.providers : {}
    if (Object.hasOwn(rawProfiles, requestedName)) {
      const other = rawProfiles[requestedName]
      throw new HttpError(
        409,
        `provider route "${requestedName}" already exists with baseURL "${typeof other?.baseURL === 'string' ? other.baseURL : ''}" and is not a CVC route; choose another provider name`,
      )
    }
    provider = requestedName
    baseURL = textInput(input, 'baseURL') || config.providers.baseURL
    if (!matchesProvider(baseURL, config.providers.match)) {
      throw new HttpError(
        400,
        `baseURL must be an https URL on a CVC host (providers.match: ${config.providers.match.join(', ')})`,
      )
    }
  }

  if (!KEY_REF_PATTERN.test(keyRef)) {
    throw new HttpError(400, `apiKeyEnv "${keyRef}" is not a valid credential reference name`)
  }

  const providedKey = normalizeApiKeyInput(input.apiKey)
  let key = providedKey
  if (key.length === 0) {
    key = await resolveKey(ctx, keyRef)
    if (key.length === 0) {
      throw new HttpError(400, `API key is required: paste it or configure ${keyRef} in the DSH credential store`)
    }
  }

  // 1. Проверить ключ и получить каталог (с обходом доменов, если он включён).
  const useAlternates = config.features.domainFallback === true
  let catalogAnswer
  try {
    catalogAnswer = await withEndpointFallback({
      configuredBaseURL: baseURL,
      endpoints: config.providers.endpoints,
      retries: config.providers.retries,
      useAlternates,
      signal,
      secret: key,
      run: (url) => api.fetchModels({
        baseURL: url,
        key,
        timeoutMs: config.providers.timeoutMs,
        signal,
      }),
    })
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(upstreamStatus(error), `API key check failed: ${messageOf(error)}`)
  }
  const catalog = Array.isArray(catalogAnswer.value) ? catalogAnswer.value : []
  if (catalog.length === 0) throw new HttpError(409, 'catalog returned no models; nothing written')
  const usedBaseURL = typeof catalogAnswer.report?.usedBaseURL === 'string' && catalogAnswer.report.usedBaseURL.length > 0
    ? catalogAnswer.report.usedBaseURL
    : baseURL

  // 2. Карта уровней: без неё модели всё равно собираются (supports_reasoning).
  const warnings = []
  let levels = { map: null, source: 'none' }
  try {
    const order = endpointCandidates(usedBaseURL, config.providers.endpoints, useAlternates)
    const mirrors = mirrorInstallerUrls(config.catalog.installerUrls, order, useAlternates)
    const answer = await api.fetchLevels({
      urls: mirrors.length > 0 ? mirrors : (useAlternates ? config.catalog.installerUrls : []),
      retries: config.providers.retries,
      timeoutMs: config.providers.timeoutMs,
      signal,
    })
    levels = { map: answer.levels, source: answer.source }
  } catch (error) {
    if (signal?.aborted === true) throw error
    warnings.push(`reasoning levels unavailable: ${messageOf(error)}`)
  }

  // 3. Собрать модели и проверить выбор модели по умолчанию до записи в патч.
  // Существующие модели маршрута — тот же вход, что у синхронизации каталога:
  // ручные поля (maxTokens и т.п.) и keepModels сохраняются, а не теряются.
  const built = buildModels(catalog, levels.map, existing?.models ?? [], { keepModels: config.catalog.keepModels })
  warnings.push(...built.warnings)
  if (built.models.length === 0) {
    throw new HttpError(409, 'catalog has no Harness-compatible text models; nothing written')
  }
  const requestedModel = textInput(input, 'defaultModel')
  const defaultModel = chooseDefaultModel(built.models, requestedModel)
  if (requestedModel.length > 0 && defaultModel.length === 0) {
    throw new HttpError(400, `defaultModel "${requestedModel}" is not in the CVC catalog`)
  }
  const modelEntry = built.models.find((model) => model.id === defaultModel)
  const requestedEffort = textInput(input, 'reasoningEffort')
  const reasoningEffort = chooseReasoningEffort(modelEntry, requestedEffort)
  if (requestedEffort.length > 0 && reasoningEffort.length === 0) {
    throw new HttpError(400, `reasoningEffort "${requestedEffort}" is not offered by model "${defaultModel}"`)
  }

  // 4. Сохранить ключ в хранилище DSH (не в патч). Делается до записи профиля:
  // если сервис credentials недоступен или запись не удалась, патч не меняется
  // вовсе. Если ключ уже настроен и ввода не было — ничего не трогаем.
  let keyStored = false
  if (providedKey.length > 0) {
    const credentials = ctx.get?.('credentials') ?? ctx.credentials
    if (credentials === null || typeof credentials !== 'object' || typeof credentials.set !== 'function') {
      throw new HttpError(409, 'the credential service is unavailable: the API key was not saved and the profile was not changed')
    }
    try {
      await credentials.set(keyRef, providedKey)
      keyStored = true
    } catch (error) {
      throw new HttpError(409, `the API key could not be stored in ${keyRef}: ${messageOf(error)}; the profile was not changed`)
    }
  }

  // 5. Записать маршрут и модели. Всё, что зависит от пользовательского ввода,
  // уже проверено; внутри edit остаётся только защита от гонки с другой правкой.
  const profile = {
    displayName: 'CheapVibeCode',
    apiKeyEnv: keyRef,
    api: 'openai-completions',
    // В маршрут пишется выбранный пользователем адрес; если запрос каталога
    // ушёл на запасной домен, это фолбэк выполнения, а не повод переписывать
    // сохранённый baseURL.
    baseURL,
    compat: { ...CVC_COMPAT },
    models: built.models,
  }
  let created = false
  if (inserting) {
    await editor.insert({
      id: config.providers.entryId,
      name: '@deepseek-ai/dsh-llm-pi-ai',
      config: { providers: { [provider]: profile } },
    })
    created = true
  } else {
    const snapshot = snapshotRow(row)
    await editor.edit(row, (current) => {
    if (!sameRow(snapshot, snapshotRow(findProviderRow(ctx, config.providers.entryId, config)))) {
        throw new HttpError(409, 'provider row changed while onboarding was running; try again')
      }
      const profiles = isPlainObject(current?.providers) ? current.providers : {}
      if (existing !== undefined) {
        const currentProfile = profiles[provider]
        if (!isPlainObject(currentProfile)) {
          throw new HttpError(409, `provider route "${provider}" is no longer present in "${config.providers.entryId}"`)
        }
        const overrides = currentProfile.modelOverrides
        if (isPlainObject(overrides) && Object.keys(overrides).length > 0) {
          throw new HttpError(409, `provider route "${provider}" uses modelOverrides; onboarding will not replace its models`)
        }
        // Маршрут должен остаться тем же: baseURL по-прежнему из providers.match,
        // api и ссылка на ключ не изменились, строка та же.
        const fresh = catalogTarget(row, config, provider, current)
        if (fresh === undefined || target === null || !sameCatalogTarget(target, fresh)) {
          throw new HttpError(409, 'provider route changed while onboarding was running; try again')
        }
        return { ...current, providers: { ...profiles, [provider]: { ...currentProfile, models: built.models } } }
      }
      if (Object.hasOwn(profiles, provider)) {
        throw new HttpError(409, `provider route "${provider}" already exists; choose another provider name`)
      }
      // Пока шёл запрос каталога, в строке мог появиться другой CVC-маршрут:
      // второй добавлять нельзя.
      const freshResolution = resolveCatalogRoute(
        { ...row, options: { ...row.options, config: current } },
        config,
      )
      if (freshResolution.reason !== 'none') {
        throw new HttpError(409, `the provider row changed while onboarding was running; retry onboarding`)
      }
      created = true
      return { ...current, providers: { ...profiles, [provider]: profile } }
    })
  }

  // 6. Модель по умолчанию. Сервис agentDefaultModel — штатный путь; если его
  // нет (например, в урезанной композиции), правим строку agent-default-model.
  let defaultApplied = false
  if (input.setDefault !== false) {
    try {
      await applyDefaultModel(ctx, editor, provider, defaultModel, reasoningEffort)
      defaultApplied = true
    } catch (error) {
      warnings.push(`default model was not changed: ${messageOf(error)}`)
    }
  }

  // 7. allowedModels сабагентов: чужие маршруты сохраняются, свои — по каталогу.
  if (config.catalog.syncAllowlist === true) {
    try {
      const applied = await applyAllowlist(ctx, editor, config, provider, built.models.map((model) => model.id))
      if (applied === false) {
        warnings.push(`allowed models not synced: profile entry "${config.catalog.allowlistEntryId}" is not available`)
      }
    } catch (error) {
      warnings.push(`allowed models not synced: ${messageOf(error)}`)
    }
  }

  log('info', `onboarding: ${created ? 'created' : 'updated'} route "${provider}" with ${built.models.length} model(s)`)
  return {
    ok: true,
    provider,
    baseURL,
    usedBaseURL,
    created,
    models: built.models.length,
    levelsSource: levels.source,
    defaultModel: defaultApplied ? defaultModel : '',
    reasoningEffort: defaultApplied ? reasoningEffort : '',
    keyStored,
    warnings,
  }
}

/**
 * Записать выбор модели по умолчанию через сервис или строку профиля.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ edit: Function }} editor
 * @param {string} provider
 * @param {string} model
 * @param {string} reasoningEffort
 */
async function applyDefaultModel(ctx, editor, provider, model, reasoningEffort) {
  const selection = { provider, model, ...(reasoningEffort.length > 0 ? { reasoningEffort } : {}) }
  const service = ctx.get?.('agentDefaultModel') ?? ctx.agentDefaultModel
  if (service !== null && typeof service === 'object' && typeof service.saveSelection === 'function') {
    await service.saveSelection(selection)
    return
  }
  const rowId = 'agent-default-model'
  const row = findEditableRow(ctx, rowId)
  if (row === undefined) throw new Error(`profile entry "${rowId}" is not available`)
  const snapshot = snapshotRow(row)
  await editor.edit(row, (current) => {
    if (!sameRow(snapshot, snapshotRow(findEditableRow(ctx, rowId)))) {
      throw new Error('agent-default-model row changed while onboarding was running')
    }
    const next = { ...current, provider, model }
    if (reasoningEffort.length > 0) next.reasoningEffort = reasoningEffort
    else delete next.reasoningEffort
    return next
  })
}

/**
 * Синхронизировать `allowedModels` строки списка сабагентов.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {{ edit: Function }} editor
 * @param {ReturnType<import('./config.js').normalizeConfig>} config
 * @param {string} provider
 * @param {string[]} ids
 * @returns {Promise<boolean>} false, если строки списка сабагентов нет в профиле.
 */
async function applyAllowlist(ctx, editor, config, provider, ids) {
  const rowId = config.catalog.allowlistEntryId
  const row = findEditableRow(ctx, rowId)
  if (row === undefined) return false
  const currentAllowed = row.options?.config?.allowedModels
  const plan = planAllowlist(currentAllowed, provider, ids)
  if (!plan.changed) return true
  const snapshot = snapshotRow(row)
  await editor.edit(row, (current) => {
    if (!sameRow(snapshot, snapshotRow(findEditableRow(ctx, rowId)))) {
      throw new Error(`row "${rowId}" changed while onboarding was running`)
    }
    const fresh = planAllowlist(current?.allowedModels, provider, ids)
    if (!fresh.changed) return current
    return { ...current, allowedModels: fresh.expected }
  })
  return true
}

/**
 * Зарегистрировать `POST /cvc/onboard`.
 *
 * @param {ReturnType<import('./http.js').createRouter>} router
 * @param {{
 *   ctx: import('@deepseek-ai/cordis').Context,
 *   readConfig: () => ReturnType<import('./config.js').normalizeConfig>,
 *   api?: { fetchModels: typeof fetchModels, fetchLevels: typeof fetchLevels },
 *   log?: (level: string, message: string) => void,
 * }} deps
 * @returns {() => void}
 */
export function installOnboardingRoutes(router, deps) {
  let active = true
  const dispose = router.register(ONBOARD_PATH, async (req, res) => {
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
    if (!isPlainObject(body)) {
      sendJson(res, 400, { ok: false, error: 'request body must be a JSON object' })
      return
    }
    try {
      const result = await onboard(deps.ctx, deps.readConfig(), body, { api: deps.api, log: deps.log })
      if (!active) {
        sendJson(res, 409, { ok: false, error: 'plugin configuration was reloaded; refresh to see the result' })
        return
      }
      sendJson(res, 200, result)
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500
      const message = messageOf(error)
      if (status >= 500 && deps.log !== undefined) deps.log('warn', `onboarding failed: ${message}`)
      sendJson(res, status, { ok: false, error: message })
    }
  })
  return () => {
    active = false
    if (typeof dispose === 'function') dispose()
  }
}

/** Для тестов и внешних проверок: экспорт CvcApiError не обязателен, но полезен. */
export { CvcApiError }
