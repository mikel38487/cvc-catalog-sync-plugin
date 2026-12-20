/**
 * Синхронизация каталога моделей с профильным патчем DSH.
 *
 * Функция делает то же, что плагин 1.0.0, но живёт в общем каркасе 2.0.0:
 *
 * 1. выбирает точную строку провайдера, передаёт её в `deps.readCatalog`
 *    и читает `GET {baseURL}/models` из её поколения общего кэша;
 * 2. забирает установщик CVC и вытаскивает карту `reasoningLevels`
 *    (`deps.api.fetchLevels`, кэш на `catalog.levelsCacheMinutes`);
 * 3. собирает `models` чистыми функциями `lib/catalog-build.js`;
 * 4. точечно пишет результат в строку `providers.entryId` через
 *    `ctx.configEditor.edit()` — единственный sanctioned-путь записи: он
 *    сохраняет комментарии и чужие строки, пишет атомарно, а `dsh-hmr`
 *    перечитывает патч без перезапуска приложения;
 * 5. синхронизирует `allowedModels` сабагентов (`catalog.syncAllowlist`).
 *
 * Сборка и проверка `minModelRatio` выполняются **внутри** колбэка `edit`: он
 * отдаёт конфиг на момент блокировки, поэтому правка, сделанная между чтением
 * и записью, не теряется.
 *
 * Контракт модуля:
 *   register(ctx, deps) -> () => void   — маршрут `POST /cvc/run`, таймеры;
 *   tool(deps) -> object                — инструмент `cvc_catalog`.
 *
 * `register` вызывается только при `features.catalogSync === true`, поэтому
 * выключенная функция не оставляет ни маршрута, ни таймера, ни инструмента.
 *
 * @module cvc-catalog-sync-plugin/lib/catalog-sync
 */
import {
  buildModels,
  diffModels,
  guardFailureMessage,
  isDiffEmpty,
  modelRatioGuard,
  planAllowlist,
} from './catalog-build.js'
import { endpointCandidates, mirrorInstallerUrls } from './fallback.js'
import {
  catalogTarget,
  findEditableRow,
  findProviderRow,
  resolveCatalogTarget,
  sameCatalogTarget,
  sameRow,
  snapshotRow,
} from './providers.js'

/** Имя инструмента ручного запуска. */
export const TOOL_NAME = 'cvc_catalog'

/**
 * Таймаут инструмента, мс.
 *
 * DSH обрывает `execute` по этому числу, поэтому оно обязано превышать
 * суммарный бюджет сетевых попыток, а не длительность одного запроса. Худший
 * случай с умолчаниями (`timeoutMs` 20 с, `retries` 5, два домена, два
 * установщика):
 *
 * - каталог: `(1 + retries) * timeoutMs` = 6 * 20 с = 120 с;
 * - уровни: `(urls * origins + retries) * timeoutMs` = (2 * 2 + 5) * 20 с = 180 с.
 *
 * Итого 300 с сети плюс запись патча; 600 с оставляют запас и на нестандартный
 * конфиг. Прежние 90 с обрывали инструмент раньше, чем фолбэк успевал дойти до
 * живого домена, и агент получал отмену вместо результата.
 */
export const TOOL_TIMEOUT_MS = 600000

/** Верхняя граница `setTimeout`/`setInterval` (2^31-1 мс). */
const MAX_TIMEOUT_MS = 2147483647

/** Нижняя граница периода автосинхронизации: чаще — почти непрерывные прогоны. */
const MIN_INTERVAL_MS = 60000

/** JSON-схема вывода инструмента: только поддерживаемые ключевые слова. */
export const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'action', 'ok', 'at', 'provider', 'catalogModels', 'currentModels', 'nextModels',
    'levelsSource', 'applied', 'added', 'removed', 'changed', 'warnings', 'allowlist', 'error',
    'endpointDomain', 'endpointAttempts', 'endpointFallback',
  ],
  properties: {
    action: { type: 'string', enum: ['status', 'plan', 'apply'] },
    ok: { type: 'boolean' },
    at: { type: 'string' },
    provider: { type: 'string' },
    catalogModels: { type: 'integer' },
    currentModels: { type: 'integer' },
    nextModels: { type: 'integer' },
    levelsSource: { type: 'string' },
    // Домен CVC, который реально отдал каталог: '' до первого прогона.
    endpointDomain: { type: 'string' },
    endpointAttempts: { type: 'integer' },
    endpointFallback: { type: 'boolean' },
    applied: { type: 'boolean' },
    added: { type: 'array', items: { type: 'string' } },
    removed: { type: 'array', items: { type: 'string' } },
    changed: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'fields'],
        properties: {
          id: { type: 'string' },
          fields: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    warnings: { type: 'array', items: { type: 'string' } },
    allowlist: {
      type: 'object',
      additionalProperties: false,
      required: ['pruned', 'added', 'skipped', 'changed'],
      properties: {
        pruned: { type: 'array', items: { type: 'string' } },
        added: { type: 'array', items: { type: 'string' } },
        skipped: { type: 'boolean' },
        changed: { type: 'boolean' },
      },
    },
    error: { type: 'string' },
  },
}

/** Текст ошибки без предположения о её типе. */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** Обычный объект, не массив и не null. */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Пустой результат синхронизации allowlist. */
function emptyAllowlist() {
  return { pruned: [], added: [], skipped: true, changed: false }
}

/**
 * Перенести отчёт обхода доменов в итог прогона.
 *
 * Отчёт приходит из `data.endpoint` общего кэша (или со свойства `endpointReport`
 * ошибки, если чтение упало). Отсутствие отчёта — например, кэш отдал снимок,
 * снятый прежней версией, — оставляет пустые значения, а не выдуманный домен.
 *
 * @param {Record<string, any>} result — итог прогона.
 * @param {unknown} report — `endpointReport` из `lib/fallback.js`.
 */
function applyEndpointReport(result, report) {
  if (report === null || typeof report !== 'object') return
  const source = /** @type {any} */ (report)
  if (typeof source.usedDomain === 'string') result.endpointDomain = source.usedDomain
  result.endpointFallback = source.fallback === true
  if (Array.isArray(source.attempts)) result.endpointAttempts = source.attempts.length
}

/** Конечное число в границах или умолчание. */
function numberOr(value, fallback, min) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min) return fallback
  return Math.min(Math.round(value), MAX_TIMEOUT_MS)
}

/**
 * Ошибка прогона с HTTP-кодом для маршрута.
 *
 * `guard` и `stale` — это 409 (конфликт состояния, клиент показывает текст),
 * остальные неожиданные ошибки — 500. Инструмент код не использует: он отдаёт
 * `ok: false` и понятный `error`.
 */
class CatalogRunError extends Error {
  /**
   * @param {number} status
   * @param {string} message
   */
  constructor(status, message) {
    super(message)
    this.name = 'CatalogRunError'
    this.status = status
  }
}

/**
 * Текст результата для модели и пользователя (как в 1.0.0).
 * @param {Record<string, any>} value
 * @returns {string}
 */
export function renderValue(value) {
  const endpoint = typeof value.endpointDomain === 'string' && value.endpointDomain.length > 0
    ? `; endpoint: ${value.endpointDomain}${value.endpointFallback === true ? ' (fallback)' : ''}`
      + `${Number.isInteger(value.endpointAttempts) && value.endpointAttempts > 1 ? ` after ${value.endpointAttempts} attempts` : ''}`
    : ''
  const lines = [
    `${value.action}: ${value.provider} — catalog ${value.catalogModels}, current ${value.currentModels}, next ${value.nextModels}; levels: ${value.levelsSource}${endpoint}${value.applied ? '; applied' : ''}`,
  ]
  if (value.added.length > 0) lines.push(`added: ${value.added.join(', ')}`)
  if (value.removed.length > 0) lines.push(`removed: ${value.removed.join(', ')}`)
  if (value.changed.length > 0) {
    lines.push(`changed: ${value.changed.map((entry) => `${entry.id} (${entry.fields.join('/')})`).join(', ')}`)
  }
  if (value.added.length === 0 && value.removed.length === 0 && value.changed.length === 0) lines.push('catalog: no difference')
  if (value.allowlist.pruned.length > 0) lines.push(`allowlist pruned: ${value.allowlist.pruned.join(', ')}`)
  if (value.allowlist.added.length > 0) lines.push(`allowlist added: ${value.allowlist.added.join(', ')}`)
  if (value.allowlist.changed && value.allowlist.pruned.length === 0 && value.allowlist.added.length === 0) {
    lines.push('allowlist: duplicates or order fixed')
  }
  for (const warning of value.warnings) lines.push(`warning: ${warning}`)
  if (value.error.length > 0) lines.push(`error: ${value.error}`)
  return lines.join('\n')
}

/**
 * Активный движок на объект `deps`: `register` создаёт его один раз, а
 * `tool(deps)` переиспользует, чтобы `status` видел последний прогон и
 * параллельные вызовы схлопывались. Если инструмент спросили без `register`
 * (например, в тесте), создаётся временный движок.
 * @type {WeakMap<object, ReturnType<typeof createEngine>>}
 */
const engines = new WeakMap()

/**
 * Собрать движок прогонов: чтение, сборка, запись, allowlist, дедупликация.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {object} deps
 */
function createEngine(ctx, deps) {
  /** Последний прогон и ожидающие операции текущего монтирования. */
  let last = null
  const inflight = new Set()
  // Даже обычный и принудительный apply проходят запись по порядку запусков.
  let applyQueue = Promise.resolve()
  let levelsCache = null
  const lifetime = new AbortController()

  function editor() {
    return ctx.get?.('configEditor') ?? ctx.configEditor
  }

  function cancelled() {
    return new CatalogRunError(409, 'catalog refresh cancelled or settings changed; run it again')
  }

  function checkActive(signal) {
    if (signal.aborted) throw cancelled()
  }

  function withoutModelOverrides(target) {
    if (target.hasOverrides) {
      throw new CatalogRunError(
        409,
        `provider route "${target.route.provider}" uses modelOverrides; a models list cannot be written beside it — `
        + 'convert the route to an explicit models list first',
      )
    }
    return target
  }

  function requireTarget(cfg, entry, selection) {
    if (entry === undefined) {
      throw new CatalogRunError(409, `profile entry "${cfg.providers.entryId}" is not available or is ambiguous`)
    }
    if (selection === undefined || selection.target === undefined) {
      throw new CatalogRunError(409, typeof selection?.error === 'string' && selection.error.length > 0
        ? selection.error
        : `no CVC provider route is configured in "${cfg.providers.entryId}"`)
    }
    return withoutModelOverrides(selection.target)
  }

  /** Проверка идентичности маршрута, в том числе внутри блокировки редактора. */
  function checkTarget(cfg, target, signal, rawConfig) {
    checkActive(signal)
    const entry = findProviderRow(ctx, cfg.providers.entryId, cfg)
    const fresh = catalogTarget(entry, cfg, target.route.provider, rawConfig)
    if (!sameCatalogTarget(target, fresh)) {
      throw new CatalogRunError(409, 'catalog provider route changed during refresh; run it again')
    }
    return withoutModelOverrides(fresh)
  }

  function modelsOf(target) {
    return target.route.models.filter(isPlainObject)
  }

  function modelIds(models) {
    return models.map(({ id }) => id).filter((id) => typeof id === 'string' && id.length > 0)
  }

  /**
   * Забрать карту уровней с первого ответившего установщика (кэш на минуты).
   *
   * Недоступность уровней не роняет прогон: существующие значения патча
   * сохраняются, новые модели падают в `supports_reasoning`.
   *
   * `catalog.installerUrls` в профиле заданы только ru-адресами, поэтому каждый
   * путь дополнительно зеркалится на все origin-кандидаты: падение ru-домена не
   * должно лишать прогон карты уровней. Порядок origin берётся из `origins` —
   * это `endpointCandidates(route.baseURL, providers.endpoints)`, то есть
   * сначала домен, на котором реально работает маршрут. Без этого после ручного
   * переключения на `cheapvibecode.ru` уровни всё равно шли бы сначала на `ru`.
   * При выключенном `features.domainFallback` допустим только origin текущего
   * `baseURL` из `origins`: ни `providers.endpoints`, ни собственные origin
   * `catalog.installerUrls` не подмешиваются. Каждый адрес пробуется один раз,
   * затем ещё `providers.retries` обращений по кругу.
   *
   * @param {ReturnType<typeof deps.config>} cfg
   * @param {AbortSignal | undefined} signal
   * @param {string[]} [origins] — порядок origin-кандидатов.
   * @returns {Promise<{ map: Record<string, string[]> | null, source: string, problems: string[] }>}
   */
  async function loadLevels(cfg, signal, origins) {
    if (levelsCache !== null && levelsCache.map !== null
      && Date.now() - levelsCache.at < cfg.catalog.levelsCacheMinutes * 60000) {
      return levelsCache
    }
    const useAlternates = cfg.features.domainFallback === true
    const order = Array.isArray(origins) && origins.length > 0
      ? origins
      : (useAlternates ? cfg.providers.endpoints : [])
    const mirrors = mirrorInstallerUrls(cfg.catalog.installerUrls, order, useAlternates)
    try {
      const answer = await deps.api.fetchLevels({
        urls: mirrors.length > 0 ? mirrors : (useAlternates ? cfg.catalog.installerUrls : []),
        retries: cfg.providers.retries,
        timeoutMs: cfg.providers.timeoutMs,
        signal,
      })
      checkActive(signal)
      levelsCache = { map: answer.levels, source: answer.source, at: Date.now(), problems: [] }
      return levelsCache
    } catch (error) {
      checkActive(signal)
      for (const problem of String(messageOf(error)).split('; ')) deps.log('warn', problem)
      levelsCache = { map: null, source: 'none', at: 0, problems: [messageOf(error)] }
      return levelsCache
    }
  }

  /**
   * Записать каталог в строку маршрута, пересобрав модели по свежему конфигу.
   *
   * `configEditor.edit` отдаёт конфиг на момент блокировки, поэтому сборка
   * внутри колбэка — единственный способ не потерять правку, сделанную между
   * чтением и записью (ручной `maxTokens`, `compat`). Там же проверяется
   * защита от усыхания каталога: её отказ не пишет файл.
   */
  async function writeModels(target, catalog, levelMap, force, cfg, signal) {
    let outcome = null
    await editor().edit(target.row.entry, (current) => {
      const fresh = modelsOf(checkTarget(cfg, target, signal, current))
      const built = buildModels(catalog, levelMap, fresh, { keepModels: cfg.catalog.keepModels })
      const guard = modelRatioGuard(fresh.length, built.models.length, cfg.catalog.minModelRatio)
      if (!force && !guard.ok) {
        throw new CatalogRunError(409, guardFailureMessage({
          currentModels: fresh.length,
          nextModels: built.models.length,
          minModelRatio: cfg.catalog.minModelRatio,
        }))
      }
      if (force && !guard.ok) {
        built.warnings.push(
          `force: model-count guard bypassed (${guard.nextModels} < ${guard.minRequired}, `
          + `${Math.round(guard.minModelRatio * 100)}% of current ${guard.currentModels})`,
        )
      }
      const diff = diffModels(fresh, built.models)
      outcome = { models: built.models, warnings: built.warnings, diff, unchanged: isDiffEmpty(diff) }
      if (outcome.unchanged) return current
      const provider = target.route.provider
      const freshProviders = current.providers
      return { ...current, providers: { ...freshProviders, [provider]: { ...freshProviders[provider], models: built.models } } }
    })
    return outcome
  }

  /**
   * Привести список доступных моделей сабагентов к каталогу маршрута.
   *
   * Чужие провайдеры сохраняются как есть: плагин владеет только своим
   * маршрутом. Если строки нет (плагин сабагентов не установлен) — пропуск.
   * @param {Array<Record<string, unknown>>} models
   * @param {ReturnType<typeof deps.config>} cfg
   * @returns {Promise<{ pruned: string[], added: string[], skipped: boolean, changed: boolean }>}
   */
  async function syncAllowlist(models, cfg, target, signal) {
    const empty = emptyAllowlist()
    if (!cfg.catalog.syncAllowlist) return empty
    checkTarget(cfg, target, signal)
    const row = snapshotRow(findEditableRow(ctx, cfg.catalog.allowlistEntryId))
    if (row === undefined) return empty
    const { entry } = row
    const catalogIds = modelIds(models)
    const provider = target.route.provider
    const snapshot = planAllowlist(entry.options.config?.allowedModels, provider, catalogIds)
    if (!snapshot.changed) return { ...empty, skipped: false }
    let outcome = null
    await editor().edit(entry, (current) => {
      const freshIds = modelIds(modelsOf(checkTarget(cfg, target, signal)))
      if (JSON.stringify(freshIds) !== JSON.stringify(catalogIds)
        || !sameRow(row, snapshotRow(findEditableRow(ctx, cfg.catalog.allowlistEntryId)))) {
        throw new CatalogRunError(409, 'catalog or allowlist changed before synchronization; run it again')
      }
      const fresh = planAllowlist(current.allowedModels, provider, freshIds)
      outcome = { pruned: fresh.pruned, added: fresh.added, changed: fresh.changed }
      return fresh.changed ? { ...current, allowedModels: fresh.expected } : current
    })
    deps.log('info', `allowed models synced: +${outcome?.added.length ?? 0}/-${outcome?.pruned.length ?? 0}`)
    return {
      pruned: outcome?.pruned ?? [],
      added: outcome?.added ?? [],
      skipped: false,
      changed: outcome?.changed ?? false,
    }
  }

  /**
   * Один прогон: каталог → модели → (при необходимости) запись.
   * Конфиг, цель и сигнал фиксируются до первого ожидания.
   */
  async function collect(reason, cfg, entry, selected, options) {
    const { signal } = options
    /** @type {Record<string, any>} */
    const result = {
      ok: false,
      reason,
      at: new Date().toISOString(),
      provider: typeof selected?.route?.provider === 'string' ? selected.route.provider : cfg.catalog.provider,
      catalogModels: 0,
      currentModels: 0,
      nextModels: 0,
      levelsSource: 'none',
      endpointDomain: '',
      endpointAttempts: 0,
      endpointFallback: false,
      applied: false,
      added: [],
      removed: [],
      changed: [],
      warnings: [],
      allowlist: emptyAllowlist(),
      error: '',
      errorStatus: 500,
    }
    try {
      checkActive(signal)
      const target = requireTarget(cfg, entry, selected)
      result.provider = target.route.provider
      checkTarget(cfg, target, signal)
      let snapshot
      try {
        snapshot = await deps.readCatalog(target)
      } catch (error) {
        // Отчёт фолбэка важен и при неудаче: без него страница показала бы
        // «нет данных» вместо «ru-домен не ответил, пробовались оба».
        applyEndpointReport(result, /** @type {any} */ (error)?.endpointReport)
        checkTarget(cfg, target, signal)
        throw error
      }
      checkTarget(cfg, target, signal)
      applyEndpointReport(result, snapshot?.data?.endpoint)
      const catalog = Array.isArray(snapshot?.data?.models) ? snapshot.data.models : []
      result.catalogModels = catalog.length
      const staleMessage = typeof snapshot?.error === 'string' && snapshot.error.length > 0
        ? snapshot.error
        : 'upstream is unavailable'
      if (snapshot?.stale === true) {
        if (options.apply === true && options.force !== true) {
          throw new CatalogRunError(
            409,
            `catalog is stale (${staleMessage}); nothing written, use force to override`,
          )
        }
        result.warnings.push(options.apply === true
          ? `force: stale catalog applied (${staleMessage})`
          : `catalog is stale: ${staleMessage}`)
      }
      if (catalog.length === 0) {
        throw new CatalogRunError(409, 'catalog returned no models; nothing written')
      }

      const levels = await loadLevels(
        cfg,
        signal,
        endpointCandidates(target.route.baseURL, cfg.providers.endpoints, cfg.features.domainFallback === true),
      )
      result.levelsSource = levels.source
      if (levels.map === null) {
        result.warnings.push('reasoning levels unavailable: existing levels preserved, new models fall back to supports_reasoning')
      }

      const currentModels = modelsOf(checkTarget(cfg, target, signal))
      result.currentModels = currentModels.length

      const built = buildModels(catalog, levels.map, currentModels, { keepModels: cfg.catalog.keepModels })
      result.nextModels = built.models.length
      const warningsBeforeBuild = result.warnings.length
      result.warnings.push(...built.warnings)

      const diff = diffModels(currentModels, built.models)
      result.added = diff.added
      result.removed = diff.removed
      result.changed = diff.changed

      const unchanged = isDiffEmpty(diff)

      if (options.apply !== true) {
        // plan ничего не пишет, поэтому защита от усыхания сообщается
        // предупреждением, а не отказом: дифф увидеть нужно.
        if (!unchanged && options.force !== true) {
          const guard = modelRatioGuard(currentModels.length, built.models.length, cfg.catalog.minModelRatio)
          if (!guard.ok) {
            result.warnings.push(
              `guard: ${guard.nextModels} models is below ${guard.minRequired} `
              + `(${Math.round(guard.minModelRatio * 100)}% of current ${guard.currentModels}); `
              + 'apply would refuse without force',
            )
          }
        }
        result.ok = true
        return result
      }

      let finalModels = currentModels
      if (!unchanged) {
        const outcome = await writeModels(target, catalog, levels.map, options.force, cfg, signal)
        result.applied = !outcome.unchanged
        finalModels = outcome.models
        result.nextModels = outcome.models.length
        result.added = outcome.diff.added
        result.removed = outcome.diff.removed
        result.changed = outcome.diff.changed
        // Предупреждения сборки на момент блокировки точнее предварительных.
        result.warnings.length = warningsBeforeBuild
        result.warnings.push(...outcome.warnings)
        if (result.applied) {
          deps.log('info', `applied catalog: ${result.nextModels} models (+${result.added.length}/-${result.removed.length}/~${result.changed.length})`)
        }
      }
      // Модели могут совпадать, а список сабагентов — разойтись.
      try {
        result.allowlist = await syncAllowlist(finalModels, cfg, target, signal)
        result.applied ||= result.allowlist.changed
      } catch (error) {
        // Если модели уже сохранены, не выдавать частичный результат за откат.
        if (!result.applied && (signal.aborted || error instanceof CatalogRunError)) throw error
        result.warnings.push(`allowed models not synced: ${messageOf(error)}`)
      }
      result.ok = true
    } catch (error) {
      const failure = signal.aborted ? cancelled() : error
      result.error = messageOf(failure)
      result.errorStatus = typeof failure?.status === 'number' ? failure.status : 500
      if (!signal.aborted) deps.log('warn', `refresh failed: ${result.error}`)
    }
    return result
  }

  /**
   * Запомнить итог прогона в общем реестре состояния (`GET /cvc/state`).
   * @param {Record<string, any>} result
   * @param {boolean} apply
   */
  function publish(result, apply) {
    const store = deps.store
    if (store === null || typeof store !== 'object') return
    try {
      if (result.ok !== true && result.error.length > 0) {
        store.setError?.(result.error)
        return
      }
      store.setRunning?.(false)
      store.setLastRun?.(toValue(result, apply ? 'apply' : 'plan'))
    } catch (error) {
      deps.log('warn', `state store write failed: ${messageOf(error)}`)
    }
  }

  /**
   * Прогон с дедупликацией: два одновременных вызова не дублируют запросы.
   * @param {'startup' | 'timer' | 'tool'} reason
   * @param {{ apply?: boolean, force?: boolean, signal?: AbortSignal }} [options]
   * @returns {Promise<Record<string, any>>}
   */
  function refresh(reason, options = {}) {
    const apply = options.apply === true
    const force = options.force === true
    const cfg = deps.config()
    const signal = options.signal instanceof AbortSignal
      ? AbortSignal.any([lifetime.signal, options.signal])
      : lifetime.signal
    if (signal.aborted) return collect(reason, cfg, undefined, undefined, { apply, force, signal })

    const entry = findProviderRow(ctx, cfg.providers.entryId, cfg)
    const selected = resolveCatalogTarget(entry, cfg)
    const target = selected.target
    // Разные режимы и разные маршруты не могут делить результат прогона.
    const key = `${apply}:${force}`
    for (const pending of inflight) {
      if (pending.key === key && !pending.signal.aborted && target !== undefined
        && (!apply || pending.callerSignal === options.signal)
        && sameCatalogTarget(pending.target, target)) return pending.promise
    }

    deps.store?.setRunning?.(true)
    const record = { key, target, signal, callerSignal: options.signal, promise: null }
    inflight.add(record)
    const run = () => collect(reason, cfg, entry, selected, { apply, force, signal })
    const operation = apply ? applyQueue.then(run) : run()
    if (apply) applyQueue = operation.then(() => {}, () => {})
    record.promise = operation.then((result) => {
      if (!lifetime.signal.aborted) {
        last = result
        publish(result, apply)
      }
      return result
    }).finally(() => {
      inflight.delete(record)
      if (inflight.size > 0 && !lifetime.signal.aborted) deps.store?.setRunning?.(true)
    })
    return record.promise
  }

  function dispose() {
    lifetime.abort()
    if (inflight.size > 0) deps.store?.setRunning?.(false)
  }

  /**
   * Итог прогона в форме ответа маршрута/инструмента (как в 1.0.0).
   * @param {Record<string, any>} result
   * @param {'status' | 'plan' | 'apply'} action
   * @returns {Record<string, any>}
   */
  function toValue(result, action) {
    return {
      action,
      ok: result.ok === true,
      at: typeof result.at === 'string' ? result.at : '',
      provider: typeof result.provider === 'string' ? result.provider : deps.config().catalog.provider,
      catalogModels: Number.isInteger(result.catalogModels) ? result.catalogModels : 0,
      currentModels: Number.isInteger(result.currentModels) ? result.currentModels : 0,
      nextModels: Number.isInteger(result.nextModels) ? result.nextModels : 0,
      levelsSource: typeof result.levelsSource === 'string' ? result.levelsSource : 'none',
      endpointDomain: typeof result.endpointDomain === 'string' ? result.endpointDomain : '',
      endpointAttempts: Number.isInteger(result.endpointAttempts) ? result.endpointAttempts : 0,
      endpointFallback: result.endpointFallback === true,
      applied: result.applied === true,
      added: Array.isArray(result.added) ? result.added : [],
      removed: Array.isArray(result.removed) ? result.removed : [],
      changed: Array.isArray(result.changed) ? result.changed : [],
      warnings: Array.isArray(result.warnings) ? result.warnings : [],
      allowlist: {
        pruned: Array.isArray(result.allowlist?.pruned) ? result.allowlist.pruned : [],
        added: Array.isArray(result.allowlist?.added) ? result.allowlist.added : [],
        skipped: result.allowlist?.skipped !== false,
        changed: result.allowlist?.changed === true,
      },
      error: typeof result.error === 'string' ? result.error : '',
    }
  }

  /**
   * Ответ `status`: последний прогон в этом движке или честная заготовка.
   * @returns {Record<string, any>}
   */
  function statusValue() {
    const cfg = deps.config()
    const entry = findProviderRow(ctx, cfg.providers.entryId, cfg)
    const selection = resolveCatalogTarget(entry, cfg)
    return toValue(last ?? {
      ok: true,
      at: '',
      provider: selection.route?.provider ?? cfg.catalog.provider,
      catalogModels: 0,
      currentModels: selection.target === undefined ? 0 : modelsOf(selection.target).length,
      nextModels: 0,
      levelsSource: 'none',
      warnings: ['no refresh has run in this process yet'],
    }, 'status')
  }

  return { refresh, toValue, statusValue, dispose }
}

/**
 * Подключить функцию синхронизации каталога.
 *
 * Регистрирует `POST /cvc/run` и таймеры автосинхронизации. Таймеры создаются
 * через `hmr.executing.exit`, чтобы не унаследовать HMR-транзакцию: иначе
 * `configEditor.edit()` на срабатывании получит «HMR transactions cannot be
 * nested». Если приватного поля у сервиса нет, авто-запись отключается
 * (таймеры только показывают дифф), а без сервиса HMR она работает как есть.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx — контекст плагина.
 * @param {object} deps — общие зависимости каркаса (см. `index.js`).
 * @returns {() => void} disposer, снимающий маршрут и таймеры.
 */
export function register(ctx, deps) {
  /** @type {Array<() => void>} */
  const disposers = []
  const engine = createEngine(ctx, deps)
  engines.set(deps, engine)

  const disposeRoute = deps.route('run', async (req, res) => {
    const method = String(req.method ?? 'GET').toUpperCase()
    if (method !== 'POST') {
      deps.http.methodNotAllowed(res, ['POST'])
      return
    }
    if (!deps.http.isJsonRequest(req)) {
      deps.http.sendJson(res, 415, { error: 'content-type: application/json required' })
      return
    }
    let body
    try {
      body = await deps.http.readJsonBody(req)
    } catch (error) {
      const status = typeof error?.status === 'number' ? error.status : 400
      deps.http.sendJson(res, status, { error: messageOf(error) })
      return
    }
    const requested = isPlainObject(body) ? body.action : undefined
    if (requested !== undefined && requested !== 'plan' && requested !== 'apply') {
      deps.http.sendJson(res, 400, { error: 'action must be "plan" or "apply"' })
      return
    }
    const action = requested === 'apply' ? 'apply' : 'plan'
    const force = isPlainObject(body) && body.force === true
    const result = await engine.refresh('tool', { apply: action === 'apply', force })
    // 409 — отказ по stale/guard: клиент покажет текст, а не «ошибку сервера».
    // Прочие неудачи (нет строки, нет ключа, сеть) остаются 200 с `ok: false`:
    // тело ответа — диагностика прогона, как у инструмента.
    const status = result.ok === true ? 200 : (result.errorStatus === 409 ? 409 : 200)
    deps.http.sendJson(res, status, engine.toValue(result, action))
  })
  disposers.push(disposeRoute)

  const hmrService = (() => {
    try {
      return typeof ctx.get === 'function' ? ctx.get('hmr') : undefined
    } catch {
      return undefined
    }
  })()
  const hmrPresent = hmrService !== undefined && hmrService !== null
  /**
   * AsyncLocalStorage HMR-транзакции, если сервис его отдаёт.
   *
   * `executing` — приватное поле Hmr, но именно им сам DSH выводит наблюдение
   * за файлами из транзакции.
   * @type {{ exit?: (factory: () => unknown) => unknown } | null}
   */
  let hmrExecuting = null
  try {
    const executing = hmrPresent ? hmrService.executing : undefined
    if (executing !== undefined && executing !== null && typeof executing.exit === 'function') {
      hmrExecuting = /** @type {any} */ (executing)
    }
  } catch {
    hmrExecuting = null
  }

  const cfg = deps.config()
  /**
   * Автоматическая запись включается, только когда таймер гарантированно
   * оказывается вне HMR-транзакции. Без HMR-сервиса транзакций не бывает.
   */
  let autoApply = cfg.catalog.autoSync && !(hmrPresent && hmrExecuting === null)
  if (cfg.catalog.autoSync && !autoApply) {
    deps.log('warn', 'auto-write disabled: the HMR service exposes no usable transaction context in this host; '
      + 'timers will only report the diff, use cvc_catalog apply')
  }

  /** Фоновый прогон по таймеру: ошибки уже внутри результата, промис не должен всплывать. */
  function backgroundRun(reason) {
    void engine.refresh(reason, { apply: autoApply }).catch((error) => {
      deps.log('warn', `background refresh failed: ${messageOf(error)}`)
    })
  }

  /**
   * Создать таймер вне текущей async-зоны.
   *
   * Плагин может активироваться внутри HMR-транзакции. Таймер, созданный
   * внутри неё, наследует AsyncLocalStorage-контекст, и `configEditor.edit()`
   * при срабатывании получает «HMR transactions cannot be nested».
   * @template T
   * @param {() => T} factory
   * @returns {T}
   */
  function scheduleOutsideHmr(factory) {
    if (hmrExecuting !== null) {
      try {
        return /** @type {T} */ (hmrExecuting.exit(factory))
      } catch (error) {
        // `exit` штатно не бросает, но если это случилось — таймер окажется
        // внутри транзакции, поэтому авто-запись выключаем до перезапуска.
        if (autoApply) {
          autoApply = false
          deps.log('warn', `auto-write disabled: HMR transaction escape failed (${messageOf(error)}); `
            + 'timers will only report the diff, use cvc_catalog apply')
        }
      }
    }
    return factory()
  }

  // Автоматика: стартовая проверка после того, как Loader устоялся, и таймер.
  if (cfg.catalog.autoSync) {
    const startupDelayMs = numberOr(cfg.catalog.startupDelayMs, 5000, 0)
    const startup = scheduleOutsideHmr(() => setTimeout(() => backgroundRun('startup'), startupDelayMs))
    startup?.unref?.()
    disposers.push(() => clearTimeout(startup))

    if (cfg.catalog.intervalHours > 0) {
      // setInterval принимает от 1 до 2^31-1 мс. Слишком малое значение
      // округлилось бы в 0 и дало почти непрерывные прогоны, поэтому нижняя
      // граница — минута.
      const requested = cfg.catalog.intervalHours * 3600000
      const periodMs = Math.min(Math.max(Math.round(requested), MIN_INTERVAL_MS), MAX_TIMEOUT_MS)
      if (requested < MIN_INTERVAL_MS) {
        deps.log('warn', `intervalHours ${cfg.catalog.intervalHours} is too small, timer raised to 1 minute`)
      } else if (requested > MAX_TIMEOUT_MS) {
        deps.log('warn', `intervalHours ${cfg.catalog.intervalHours} is too large, timer clamped to 24.8 days`)
      }
      const timer = scheduleOutsideHmr(() => setInterval(() => backgroundRun('timer'), periodMs))
      timer?.unref?.()
      disposers.push(() => clearInterval(timer))
    }
  }

  return () => {
    engine.dispose()
    for (const dispose of disposers.reverse()) {
      if (typeof dispose === 'function') dispose()
    }
    if (engines.get(deps) === engine) engines.delete(deps)
  }
}

/**
 * Описание инструмента `cvc_catalog` (status / plan / apply, force).
 *
 * `tool(deps)` вызывается каркасом сразу после `register(ctx, deps)` с тем же
 * объектом `deps`, поэтому инструмент переиспользует движок функции: `status`
 * видит последний прогон, а параллельный `apply` схлопывается с ручным
 * маршрутом. При выключенной функции (например, гонка с volatile-правкой)
 * `execute` отвечает понятной ошибкой, а не идёт в сеть.
 *
 * @param {object} deps
 * @returns {object}
 */
export function tool(deps) {
  const engine = engines.get(deps) ?? createEngine(deps.ctx, deps)
  return {
    name: TOOL_NAME,
    description: 'Refresh the CheapVibeCode model catalog in the DSH profile patch. '
      + 'Reads the provider catalog and the reasoning-level map from the official installer, '
      + 'then rewrites only the configured provider route models and, when enabled, the '
      + 'subagent allowed-model list. Actions: status (last run in this process, no network), '
      + 'plan (fetch and show the diff without writing), apply (fetch and write). '
      + 'A write happens only when the catalog changed, and is refused when the response '
      + 'shrinks below the configured share of the current model count unless force is set. '
      + 'The change is applied without restarting DSH.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'plan', 'apply'],
          description: 'status: report the last run in this process without network. '
            + 'plan: fetch and return the diff without writing. apply: fetch and write the catalog.',
        },
        force: {
          type: 'boolean',
          description: 'apply only: write even when the response is smaller than the model-count guard allows.',
        },
      },
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: 'text', text: renderValue(value) }],
    },
    timeoutMs: TOOL_TIMEOUT_MS,
    async execute(args, exec) {
      const action = isPlainObject(args) && (args.action === 'status' || args.action === 'plan' || args.action === 'apply')
        ? args.action
        : 'status'
      const features = typeof deps.features === 'function' ? deps.features() : null
      if (features !== null && features !== undefined && features.catalogSync !== true) {
        return engine.toValue({
          ok: false,
          at: new Date().toISOString(),
          catalogModels: 0,
          currentModels: 0,
          nextModels: 0,
          levelsSource: 'none',
          warnings: [],
          error: 'catalog sync is disabled in settings (features.catalogSync=false); '
            + 'enable it on the plugin settings page to use cvc_catalog',
        }, action)
      }
      if (action === 'status') return engine.statusValue()
      const result = await engine.refresh('tool', {
        apply: action === 'apply',
        force: isPlainObject(args) && args.force === true,
        signal: exec?.signal,
      })
      return engine.toValue(result, action)
    },
  }
}
