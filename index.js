/**
 * cvc-catalog-sync-plugin 2.0.0 — три функции CheapVibeCode в одном плагине.
 *
 * Синхронизация каталога, коэффициенты моделей и баланс ключа включаются
 * независимо группой `features`. Выключенная функция не регистрирует ничего:
 * её маршрут отвечает 404, таймер не создаётся, инструмент не появляется.
 * Страница настроек существует всегда — это и есть переключатель.
 * Четвёртый переключатель `features.domainFallback` управляет автоматическим
 * обходом доменов во всех трёх функциях и экспериментальной обёрткой модели.
 *
 * Все поля `Config` объявлены `.volatile()`, поэтому правка строки патча
 * приходит событием `loader/volatile-update` и применяется на лету: каркас
 * перемонтирует только затронутые функции, не перезапуская плагин.
 *
 * Контракт функций (lib/catalog-sync.js, lib/coefficients.js, lib/balance.js):
 *   register(ctx, deps) -> () => void   — вызывается при включении функции;
 *   tool(deps) -> object | null         — описание инструмента, если он есть.
 *
 * @module cvc-catalog-sync-plugin
 */
import { readFileSync } from 'node:fs'

import * as balanceModule from './lib/balance.js'
import * as catalogSyncModule from './lib/catalog-sync.js'
import * as coefficientsModule from './lib/coefficients.js'
import { createCatalogCache } from './lib/cache.js'
import {
  Config,
  featuresOf,
  normalizeConfig,
  readPluginConfig,
  sameConfig,
} from './lib/config.js'
import * as apiModule from './lib/cvc-api.js'
import { CvcApiError, fetchLevels, fetchModels } from './lib/cvc-api.js'
import { endpointCandidates, withEndpointFallback } from './lib/fallback.js'
import * as httpModule from './lib/http.js'
import { CVC_PREFIX, createRouter, methodNotAllowed, sendJson } from './lib/http.js'
import { createModelFallback } from './lib/model-fallback.js'
import { installOnboardingRoutes } from './lib/onboarding.js'
import * as providersModule from './lib/providers.js'
import {
  apiKeyFor, catalogTarget, findProviderEntry, findProviderRow, resolveCatalogTarget,
  resolveKey, resolveRoutes, routesFromEntry, sameCatalogTarget,
} from './lib/providers.js'
import { createStateStore, installStateRoutes } from './lib/state.js'

/** Идентификатор строки композиции; совпадает с id в cordis.patch.yml. */
export const SELF_ROW_ID = 'cvc-catalog-sync'

/** Имя плагина в терминах Cordis. */
export const name = 'cvc-catalog-sync'

/**
 * Сервисы, без которых плагин не работает: запись профильного патча, реестр
 * инструментов и разрешение ссылки на ключ. Loader отложит запуск, а не упадёт.
 */
export const inject = ['configEditor', 'tools', 'credentials']

export { Config }

/** Версия из package.json; при нечитаемом манифесте — запасная строка. */
export const VERSION = (() => {
  try {
    const manifest = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
    return typeof manifest.version === 'string' && manifest.version.length > 0 ? manifest.version : '0.0.0'
  } catch {
    return '0.0.0'
  }
})()

/** Модули функций по ключам переключателей. */
const MODULES = Object.freeze({
  catalogSync: catalogSyncModule,
  coefficients: coefficientsModule,
  balance: balanceModule,
})

/** Ключи, у которых есть отдельный модуль для монтирования. */
const MODULE_FEATURE_KEYS = Object.freeze(Object.keys(MODULES))

/** Текст ошибки без предположения о её типе. */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Подключить плагин.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {unknown} [config] — конфиг строки патча (объект со ссылками).
 */
export function apply(ctx, config = {}) {
  /** Действующий нормализованный конфиг; обновляется в applyConfig. */
  let current = readPluginConfig(config)

  /** Последний прогон и статус для `/cvc/state`. */
  const store = createStateStore()

  /** Один prefix-маршрут на весь плагин: выключенная функция даёт 404. */
  const router = createRouter({
    prefix: CVC_PREFIX,
    log: (message) => log('warn', message),
  })

  /** @type {Map<string, () => void>} */
  const mounted = new Map()

  /**
   * Записать строку в лог хоста, не падая на профиле без логгера.
   * @param {'info' | 'warn' | 'error'} level
   * @param {string} message
   */
  function log(level, message) {
    const line = `cvc-catalog-sync: ${message}`
    const logger = ctx.logger
    if (logger !== null && logger !== undefined && typeof logger[level] === 'function') {
      logger[level](line)
      return
    }
    if (level === 'error') console.error(line)
  }

  /** Общий кэш синхронизации и коэффициентов для одного конкретного маршрута. */
  let cachedTarget
  const cache = createCatalogCache({
    async client(signal) {
      const target = cachedTarget
      const cfg = current
      const providers = routesFromEntry(target.row.entry, cfg)
        .map(({ provider, displayName }) => ({ provider, displayName }))
      const key = await resolveKey(ctx, target.keyRef)
      signal.throwIfAborted()
      // Фолбэк по доменам CVC: сохранённый baseURL маршрута не меняется,
      // подмена живёт только внутри этого запроса, а отчёт едет в `data`.
      const { value, report } = await withEndpointFallback({
        configuredBaseURL: target.route.baseURL,
        endpoints: cfg.providers.endpoints,
        retries: cfg.providers.retries,
        useAlternates: cfg.features.domainFallback === true,
        secret: key,
        signal,
        run: (baseURL) => fetchModels({ baseURL, key, timeoutMs: cfg.providers.timeoutMs, signal }),
      })
      if (report.fallback === true) {
        log('warn', `catalog: ${report.configuredBaseURL} did not answer, used ${report.usedDomain} after ${report.attempts.length} attempt(s)`)
      }
      return { models: value, providers, fetchedAt: new Date().toISOString(), endpoint: report }
    },
    ttlMs: () => Math.max(1, current.coefficients.refreshMinutes) * 60000,
  })

  function cacheFor(target) {
    if (!sameCatalogTarget(cachedTarget, target)) {
      cachedTarget = target
      cache.clear()
    }
    return cache
  }

  /**
   * Цель чтения каталога: сначала редактируемая строка, затем строка-владелец
   * маршрутов (например, внутри include-группы). Маршрут ищется по baseURL,
   * а `catalog.provider` служит только подсказкой по имени.
   */
  function resolveReadTarget(cfg) {
    const entry = findProviderRow(ctx, cfg.providers.entryId, cfg)
    return resolveCatalogTarget(entry, cfg)
  }

  /** Коэффициенты могут использовать запасной маршрут; запись каталога — нет. */
  async function coefficientsCacheRead() {
    const cfg = current
    const selection = resolveReadTarget(cfg)
    if (selection.target !== undefined) return cacheFor(selection.target).get()
    // Чтение каталога для коэффициентов безопасно и на запасном CVC-маршруте:
    // это только GET /models, запись идёт строго в выбранный маршрут.
    const { entry } = findProviderEntry(ctx, cfg.providers.entryId)
    const fallbackRoute = routesFromEntry(entry, cfg)[0]
    const fallback = fallbackRoute === undefined ? undefined : catalogTarget(entry, cfg, fallbackRoute.provider)
    if (fallback !== undefined) return cacheFor(fallback).get()
    throw new CvcApiError('no-route', selection.error.length > 0
      ? selection.error
      : `no CVC provider route is configured in "${cfg.providers.entryId}"`)
  }

  /**
   * Кандидаты для перехвата запросов к модели: `baseURL` маршрута первым,
   * затем `providers.endpoints` без повторов.
   * @returns {string[]}
   */
  function modelEndpointCandidates() {
    const cfg = current
    const entry = findProviderRow(ctx, cfg.providers.entryId, cfg)
    const selection = resolveCatalogTarget(entry, cfg)
    // Неоднозначность или подсказка на не-CVC маршрут — не повод молча выбрать
    // другой домен: без разрешённого маршрута обёртка не перехватывает запросы.
    if (selection.route === undefined) return []
    return endpointCandidates(selection.route.baseURL, cfg.providers.endpoints, cfg.features.domainFallback === true)
  }

  /**
   * Экспериментальный перехват сетевых ошибок запросов к модели.
   *
   * Живёт на `globalThis.fetch`, потому что OpenAI SDK внутри pi-ai берёт его
   * при создании клиента и не принимает подмену через конфиг. Ставится и
   * снимается по `providers.modelFallback`; последний отчёт уходит в
   * `/cvc/state` как `lastModelRequest`.
   */
  const modelFallback = createModelFallback({
    candidates: modelEndpointCandidates,
    retries: () => current.providers.retries,
    log,
  })

  /** Привести обёртку `fetch` в соответствие с флагом `providers.modelFallback`. */
  function syncModelFallback() {
    const wanted = current.providers.modelFallback === true && current.features.domainFallback === true
    if (wanted && !modelFallback.installed()) {
      modelFallback.install()
      log('info', 'experimental model-request fallback installed on globalThis.fetch')
    } else if (!wanted && modelFallback.installed()) {
      modelFallback.dispose()
      log('info', 'experimental model-request fallback removed from globalThis.fetch')
    }
  }

  /**
   * Общие зависимости функций.
   *
   * Модуль получает живой доступ к конфигу (`config()`), общий кэш каталога,
   * реестр состояния и helpers HTTP — но не сам `webServer`: маршруты
   * регистрируются в общей таблице через `route()`.
   * @returns {object}
   */
  function createFeatureDeps() {
    return Object.freeze({
      ctx,
      version: VERSION,
      /** Актуальный нормализованный конфиг. */
      config: () => current,
      /** Только переключатели. */
      features: () => featuresOf(current),
      log,
      /** Зарегистрировать подмаршрут `/cvc/<path>`; вернуть disposer. */
      route: (path, handler) => router.register(path, handler),
      http: httpModule,
      api: apiModule,
      providers: providersModule,
      cache: { get: coefficientsCacheRead },
      /** Тот же маршрут, который движок уже проверил как цель записи. */
      readCatalog: (target) => cacheFor(target).get({ force: true }),
      store,
      /** Маршруты CheapVibeCode по текущему конфигу. */
      routes: () => resolveRoutes(ctx, current),
      /** Ключ по ссылке (пустая строка, если не настроен). */
      key: (ref) => resolveKey(ctx, ref),
      /** Имя записи ключа для маршрута с учётом общего запасного имени. */
      apiKeyFor: (route) => apiKeyFor(route, current),
    })
  }

  const featureDeps = createFeatureDeps()

  /**
   * Включить функцию: вызвать `register` и зарегистрировать её инструмент.
   * @param {string} feature
   */
  function mountFeature(feature) {
    if (mounted.has(feature)) return
    const module = MODULES[feature]
    if (module === undefined || typeof module.register !== 'function') {
      log('warn', `feature "${feature}" has no module`)
      return
    }
    const disposers = []
    const disposeModule = module.register(ctx, featureDeps)
    if (typeof disposeModule === 'function') disposers.push(disposeModule)

    if (typeof module.tool === 'function') {
      const spec = module.tool(featureDeps)
      if (spec !== null && spec !== undefined) {
        const tools = ctx.get?.('tools') ?? ctx.tools
        if (tools !== null && tools !== undefined && typeof tools.register === 'function') {
          disposers.push(tools.register(spec))
        } else {
          log('warn', `feature "${feature}": tools service is unavailable, "${spec.name ?? 'tool'}" is not registered`)
        }
      }
    }

    mounted.set(feature, () => {
      for (const dispose of disposers.reverse()) {
        if (typeof dispose === 'function') dispose()
      }
    })
  }

  /**
   * Выключить функцию: снять маршруты, таймеры и инструмент.
   * @param {string} feature
   */
  function unmountFeature(feature) {
    const dispose = mounted.get(feature)
    if (dispose === undefined) return
    mounted.delete(feature)
    try {
      dispose()
    } catch (error) {
      log('warn', `feature "${feature}" teardown failed: ${messageOf(error)}`)
    }
  }

  /**
   * Применить новый конфиг без перезапуска плагина.
   *
   * Перемонтируются только функции: их таймеры и маршруты должны увидеть новые
   * значения, а `apply()` повторно не вызывается — ссылки уже обновлены.
   * Если обычные (не переключательные) настройки поменялись у уже включённой
   * функции, она перемонтируется тоже: иначе, например, новый интервал
   * автосинхронизации подхватился бы только после перезапуска DSH.
   * @param {ReturnType<typeof normalizeConfig>} next
   */
  function applyConfig(next) {
    if (sameConfig(next, current)) return
    const previous = current
    current = next
    const featuresChanged = !sameConfig(previous.features, next.features)
    const providersChanged = !sameConfig(previous.providers, next.providers)
    const catalogChanged = !sameConfig(previous.catalog, next.catalog)
    if (featuresChanged || providersChanged || catalogChanged) {
      cachedTarget = undefined
      cache.clear()
    }
    // Смена переключателей снимает все функции. Изменение каталога меняет
    // источник и для коэффициентов, поэтому их ожидающий ответ тоже снимаем.
    const remount = new Set()
    if (featuresChanged) {
      for (const feature of MODULE_FEATURE_KEYS) remount.add(feature)
    } else {
      if (providersChanged || (previous.features.catalogSync === true && catalogChanged)) remount.add('catalogSync')
      if (previous.features.coefficients === true && catalogChanged) remount.add('coefficients')
      if (providersChanged
        || (previous.features.coefficients === true && !sameConfig(previous.coefficients, next.coefficients))) remount.add('coefficients')
      if (providersChanged
        || (previous.features.balance === true && !sameConfig(previous.balance, next.balance))) remount.add('balance')
    }
    for (const feature of remount) unmountFeature(feature)
    for (const feature of MODULE_FEATURE_KEYS) {
      if (current.features[feature] === true) mountFeature(feature)
    }
    syncModelFallback()
    log('info', 'configuration updated without restart')
  }

  // Базовые маршруты: состояние и переключатели есть всегда, даже когда все
  // три функции выключены — страница настроек и есть переключатель.
  ctx.effect(() => {
    const disposers = [
      installStateRoutes(router, {
        ctx,
        rowId: SELF_ROW_ID,
        version: VERSION,
        readConfig: () => current,
        store,
        readLastBalance: () => balanceModule.lastBalanceSnapshot(featureDeps),
        readLastModelRequest: () => modelFallback.report(),
        // Смена домена маршрута обязана обнулить кэш каталога: `cacheFor`
        // сравнивает target, но ждать следующего чтения незачем.
        onEndpointChange: () => {
          cachedTarget = undefined
          cache.clear()
        },
      }),
      installOnboardingRoutes(router, {
        ctx,
        readConfig: () => current,
        api: { fetchModels, fetchLevels },
        log: (level, message) => {
          if (level === 'warn') log('warn', message)
          else log('info', message)
        },
      }),
      router.register('health', (req, res) => {
        if (String(req.method ?? 'GET').toUpperCase() !== 'GET') {
          methodNotAllowed(res, ['GET'])
          return
        }
        sendJson(res, 200, { ok: true, version: VERSION })
      }),
    ]
    return () => {
      for (const dispose of disposers) {
        if (typeof dispose === 'function') dispose()
      }
    }
  }, 'cvc-catalog-sync: state routes')

  // Первичное монтирование по текущему конфигу.
  for (const feature of MODULE_FEATURE_KEYS) {
    if (current.features[feature] === true) mountFeature(feature)
  }
  syncModelFallback()

  // Правка volatile-полей строки патча: перемонтировать функции по новым
  // значениям. `sameConfig` не даст сделать работу дважды (например, после
  // PUT /cvc/config, который уже применил конфиг сам).
  ctx.effect(() => ctx.on('loader/volatile-update', () => {
    applyConfig(readPluginConfig(config))
  }), 'cvc-catalog-sync: volatile config')

  // Выключение плагина снимает всё, что зарегистрировали функции, включая
  // обёртку глобального `fetch`: чужой код не должен остаться на нашей подмене.
  ctx.effect(() => () => {
    for (const feature of MODULE_FEATURE_KEYS) unmountFeature(feature)
    modelFallback.dispose()
    cache.clear()
  }, 'cvc-catalog-sync: feature teardown')

  // Без веб-сервера или штатной авторизации плагин живёт инструментами.
  ctx.inject(['webServer', 'connection'], (web) => {
    web.effect(() => router.attach(web.webServer, web.connection), 'cvc-catalog-sync: browser API')
  })

  // Своя страница настроек: форма строится клиентом, автогенерация не нужна.
  // Регистрация внутри inject — плагин обязан грузиться и без Settings.
  ctx.inject(['settings'], (scoped) => {
    scoped.effect(
      () => scoped.settings.configure({ auto: false }, scoped.fiber),
      'cvc-catalog-sync: settings policy',
    )
  })
}
