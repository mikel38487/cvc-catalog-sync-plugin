/**
 * Автоматический фолбэк запросов плагина на запасные домены CheapVibeCode.
 *
 * У CVC два основных домена — `ru.cheapvibecode.ru` и `cheapvibecode.ru`, и
 * любой из них может лечь независимо (наблюдение от 2026-12-16: отказ
 * `ru.`-домена на стороне Cloudflare с `UND_ERR_CONNECT_TIMEOUT`). Маршрут
 * провайдера в профильном патче хранит один `baseURL`, поэтому плагин обходит
 * кандидатов сам: сначала адрес маршрута, затем `providers.endpoints`.
 *
 * Правила обхода:
 *
 * - кандидат выбирается по кругу, пока не исчерпан бюджет `1 + retries`
 *   попыток; список из одного домена тоже даёт `1 + retries` попыток;
 * - повторяются только сетевые и временные сбои (`network`, `timeout`,
 *   HTTP 502/503/504/520–530). Отмена, 401/403, прочие 4xx, битый JSON и
 *   ошибки конфигурации пробрасываются сразу: повтор их не вылечит;
 * - внешний `AbortSignal` прекращает обход немедленно;
 * - сохранённый `baseURL` маршрута не меняется — подмена живёт только внутри
 *   одного запроса;
 * - в отчёте и в текстах ошибок нет ни ключа, ни длинных тел апстрима.
 *
 * @module cvc-catalog-sync-plugin/lib/fallback
 */
import { redact } from './cvc-api.js'

/** Коды `CvcApiError`, которые имеет смысл повторить на другом домене. */
export const RETRYABLE_CODES = Object.freeze(['network', 'timeout'])

/** Статусы апстрима, которые считаются временным сбоем. */
export const RETRYABLE_STATUS = Object.freeze([502, 503, 504])

/** Диапазон статусов Cloudflare «origin умер» — тоже временный сбой. */
export const CLOUDFLARE_STATUS_MIN = 520

/** Верхняя граница диапазона статусов Cloudflare. */
export const CLOUDFLARE_STATUS_MAX = 530

/** Верхняя граница одного текста ошибки в отчёте: отчёт едет в браузер. */
export const ATTEMPT_ERROR_LIMIT = 160

/** Верхняя граница `retries`; совпадает с `MAX_RETRIES` конфигурации. */
export const MAX_RETRIES = 10

/** Обычный объект, не массив и не null. */
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Снять хвостовые слэши: адреса приходят из конфигурации и из патча. */
function stripTrailingSlashes(value) {
  let end = value.length
  while (end > 0 && value[end - 1] === '/') end -= 1
  return value.slice(0, end)
}

/**
 * Ключ сравнения адресов: регистр и хвостовые слэши не различают домены.
 * @param {string} value
 * @returns {string}
 */
function compareKey(value) {
  return stripTrailingSlashes(value.trim()).toLowerCase()
}

/**
 * Нормализовать базовый адрес: `http(s)` без хвостовых пробелов или `null`.
 * @param {unknown} value
 * @returns {string | null}
 */
export function normalizeEndpoint(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed.length === 0) return null
  try {
    const url = new URL(trimmed)
    return url.protocol === 'https:' || url.protocol === 'http:' ? trimmed : null
  } catch {
    return null
  }
}

/**
 * Имя хоста адреса; пустая строка, если адрес не читается.
 * @param {unknown} value
 * @returns {string}
 */
export function domainOf(value) {
  if (typeof value !== 'string' || value.trim().length === 0) return ''
  try {
    return new URL(value.trim()).hostname.toLowerCase()
  } catch {
    return ''
  }
}

/**
 * Origin адреса; `null`, если адрес не читается или не `http(s)`.
 * @param {unknown} value
 * @returns {string | null}
 */
export function originOf(value) {
  if (typeof value !== 'string' || value.trim().length === 0) return null
  try {
    const url = new URL(value.trim())
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null
  } catch {
    return null
  }
}

/**
 * Упорядоченный список кандидатов: текущий адрес маршрута первым, затем
 * `providers.endpoints` без повторов текущего и без повторов друг друга.
 *
 * Пустой или мусорный `configuredBaseURL` не создаёт кандидата: тогда обход
 * начинается сразу со списка доменов. Пустой результат означает, что валидных
 * адресов нет вовсе, и вызывающий код получит штатную ошибку `invalid-base-url`.
 *
 * @param {unknown} configuredBaseURL — `baseURL` маршрута из патча.
 * @param {unknown} endpoints — `providers.endpoints` из конфига.
 * @param {boolean} [useAlternates=true] — брать ли `providers.endpoints`;
 *   `false` оставляет только текущий адрес маршрута.
 * @returns {string[]} кандидаты в порядке обхода.
 */
export function endpointCandidates(configuredBaseURL, endpoints, useAlternates = true) {
  /** @type {string[]} */
  const list = []
  const seen = new Set()
  const push = (value) => {
    const normalized = normalizeEndpoint(value)
    if (normalized === null) return
    const key = compareKey(normalized)
    if (seen.has(key)) return
    seen.add(key)
    list.push(normalized)
  }
  push(configuredBaseURL)
  if (useAlternates !== false && Array.isArray(endpoints)) {
    for (const item of endpoints) push(item)
  }
  return list
}

/**
 * Совпадают ли два адреса с точностью до регистра и хвостовых слэшей.
 *
 * Пустой адрес не совпадает ни с чем, включая другой пустой: «адреса нет» —
 * это отсутствие значения, а не равенство двух отсутствий.
 *
 * @param {unknown} left
 * @param {unknown} right
 * @returns {boolean}
 */
export function sameEndpoint(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  const key = compareKey(left)
  return key.length > 0 && key === compareKey(right)
}

/**
 * Число дополнительных попыток: целое в `[0, MAX_RETRIES]`, иначе 0.
 * @param {unknown} value
 * @returns {number}
 */
export function retriesOf(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  const truncated = Math.trunc(value)
  if (truncated < 0) return 0
  return Math.min(truncated, MAX_RETRIES)
}

/** Машинный код ошибки или `'unavailable'`. */
function codeOf(error) {
  const code = /** @type {any} */ (error)?.code
  return typeof code === 'string' && code.length > 0 ? code : 'unavailable'
}

/** HTTP-статус ошибки, если он есть. */
function statusOf(error) {
  const status = /** @type {any} */ (error)?.status
  return typeof status === 'number' && Number.isFinite(status) ? status : undefined
}

/**
 * Повторять ли ошибку на другом домене.
 *
 * Только сетевые и временные сбои: `network`, `timeout` (в том числе
 * `UND_ERR_CONNECT_TIMEOUT`, который undici отдаёт как `TimeoutError` или как
 * сетевую ошибку) и HTTP 502/503/504/520–530. Всё остальное — отмена, отказ
 * авторизации, прочие 4xx, битый JSON, неверный адрес или отсутствующий ключ —
 * повтор не вылечит, и лишние запросы только тратят время и квоту.
 *
 * @param {unknown} error
 * @returns {boolean}
 */
export function isRetryableError(error) {
  if (!isPlainObject(error) && !(error instanceof Error)) return false
  const code = codeOf(error)
  if (RETRYABLE_CODES.includes(code)) return true
  const status = statusOf(error)
  if (status === undefined) return false
  if (RETRYABLE_STATUS.includes(status)) return true
  return status >= CLOUDFLARE_STATUS_MIN && status <= CLOUDFLARE_STATUS_MAX
}

/**
 * Короткий текст ошибки одной попытки: без ключа и без длинного тела.
 * @param {unknown} error
 * @param {string} [secret] — значение ключа, если оно известно вызывающему.
 * @returns {string}
 */
export function attemptErrorText(error, secret = '') {
  const message = error instanceof Error ? error.message : String(error ?? '')
  const text = redact(message, secret)
  return text.length > ATTEMPT_ERROR_LIMIT ? `${text.slice(0, ATTEMPT_ERROR_LIMIT)}…` : text
}

/**
 * @typedef {{
 *   baseURL: string,
 *   domain: string,
 *   ok: boolean,
 *   code?: string,
 *   status?: number,
 *   error?: string,
 * }} EndpointAttempt
 */

/**
 * @typedef {{
 *   configuredBaseURL: string,
 *   usedBaseURL: string | null,
 *   usedDomain: string,
 *   fallback: boolean,
 *   attempts: EndpointAttempt[],
 * }} EndpointReport
 */

/**
 * Единый отчёт об обходе доменов.
 *
 * `fallback` — признак того, что ответил не сконфигурированный адрес маршрута.
 * Сравнение идёт по адресам, а не по числу попыток: повтор на том же домене
 * (когда кандидат один) фолбэком не является. `usedBaseURL` при неудаче `null`:
 * показывать адрес, который не ответил, как сработавший было бы ложью.
 *
 * @param {{ configuredBaseURL: string, usedBaseURL: string | null, attempts: EndpointAttempt[] }} input
 * @returns {EndpointReport}
 */
export function createEndpointReport(input) {
  const attempts = Array.isArray(input.attempts) ? input.attempts : []
  const configuredBaseURL = typeof input.configuredBaseURL === 'string' ? input.configuredBaseURL : ''
  const usedBaseURL = typeof input.usedBaseURL === 'string' && input.usedBaseURL.length > 0 ? input.usedBaseURL : null
  return {
    configuredBaseURL,
    usedBaseURL,
    usedDomain: usedBaseURL === null ? '' : domainOf(usedBaseURL),
    fallback: usedBaseURL !== null && !sameEndpoint(usedBaseURL, configuredBaseURL),
    attempts: attempts.map((attempt) => ({ ...attempt })),
  }
}

/**
 * Повесить отчёт на ошибку, не потеряв её код и статус.
 * @param {unknown} error
 * @param {EndpointReport} report
 * @returns {unknown} та же ошибка.
 */
export function attachEndpointReport(error, report) {
  if (isPlainObject(error) || error instanceof Error) {
    try {
      Object.defineProperty(error, 'endpointReport', { value: report, enumerable: false, configurable: true, writable: true })
    } catch {
      // Замороженная ошибка теряет отчёт, но не становится причиной падения.
    }
  }
  return error
}

/** Запись неудачной попытки: только то, что безопасно показать в браузере. */
function failedAttempt(baseURL, error, secret) {
  /** @type {EndpointAttempt} */
  const attempt = { baseURL, domain: domainOf(baseURL), ok: false, code: codeOf(error) }
  const status = statusOf(error)
  if (status !== undefined) attempt.status = status
  attempt.error = attemptErrorText(error, secret)
  return attempt
}

/**
 * Выполнить запрос с автоматическим обходом доменов.
 *
 * `run(baseURL, attempt)` обязан делать один запрос к переданному адресу и
 * бросать `CvcApiError` (или другую ошибку с `code`/`status`). Возвращает
 * `{ value, report }`; при исчерпании бюджета или на неповторяемой ошибке
 * бросает последнюю ошибку с неперечислимым свойством `endpointReport`.
 *
 * @param {{
 *   configuredBaseURL?: unknown,
 *   endpoints?: unknown,
 *   retries?: unknown,
 *   useAlternates?: boolean,
 *   signal?: AbortSignal | null,
 *   secret?: string,
 *   run: (baseURL: string, attempt: number) => Promise<any>,
 * }} options
 * @returns {Promise<{ value: any, report: EndpointReport }>}
 */
export async function withEndpointFallback(options) {
  const run = options?.run
  if (typeof run !== 'function') throw new TypeError('withEndpointFallback: run must be a function')
  const configuredBaseURL = typeof options.configuredBaseURL === 'string' ? options.configuredBaseURL.trim() : ''
  const candidates = endpointCandidates(configuredBaseURL, options.endpoints, options.useAlternates !== false)
  // Без валидных кандидатов запрос всё равно делается один раз: свой
  // `invalid-base-url` понятнее, чем выдуманная ошибка фолбэка.
  const list = candidates.length > 0 ? candidates : [configuredBaseURL]
  const budget = 1 + retriesOf(options.retries)
  const signal = options.signal instanceof AbortSignal ? options.signal : undefined
  const secret = typeof options.secret === 'string' ? options.secret : ''

  /** @type {EndpointAttempt[]} */
  const attempts = []
  let lastError = null

  /** Отчёт по текущему набору попыток. */
  const report = (usedBaseURL = null) => createEndpointReport({ configuredBaseURL, usedBaseURL, attempts })

  for (let index = 0; index < budget; index += 1) {
    if (signal?.aborted === true) {
      if (lastError !== null) throw attachEndpointReport(lastError, report())
      signal.throwIfAborted()
    }
    const baseURL = list[index % list.length]
    try {
      const value = await run(baseURL, index)
      attempts.push({ baseURL, domain: domainOf(baseURL), ok: true })
      return { value, report: report(baseURL) }
    } catch (error) {
      attempts.push(failedAttempt(baseURL, error, secret))
      lastError = error
      if (!isRetryableError(error)) throw attachEndpointReport(error, report())
      if (signal?.aborted === true) throw attachEndpointReport(error, report())
    }
  }
  throw attachEndpointReport(lastError, report())
}

/**
 * Зеркала адресов установщика: каждый путь на каждом origin-кандидате.
 *
 * `catalog.installerUrls` в профиле заданы только ru-адресами, поэтому падение
 * ru-домена оставляет прогон каталога без карты уровней. Обход идёт по доменам,
 * а не по путям: сначала все адреса установщика на origin первого кандидата,
 * затем на origin второго и так далее. При полностью лежащем домене карта
 * уровней находится за число попыток, равное числу адресов, а не их произведению
 * с числом доменов. Порядок origin задаёт вызывающий код — обычно это
 * `endpointCandidates(route.baseURL, providers.endpoints)`, то есть первым идёт
 * домен, на котором маршрут работает сейчас. Путь и query сохраняются, повторы
 * отбрасываются; при включённом фолбэке origin, которых нет в списке кандидатов,
 * добавляются в конец, чтобы configured-адрес установщика не потерялся. При
 * `useAlternates === false` список `endpoints` — единственный источник origin:
 * собственные origin из `urls` не добавляются, пустой список даёт пустой ответ.
 *
 * @param {unknown} urls — `catalog.installerUrls`.
 * @param {unknown} endpoints — порядок origin-кандидатов.
 * @param {boolean} [useAlternates] — разрешено ли добавлять origin из `urls`.
 * @returns {string[]} адреса в порядке обхода.
 */
export function mirrorInstallerUrls(urls, endpoints, useAlternates = true) {
  const source = Array.isArray(urls)
    ? urls.filter((item) => typeof item === 'string' && item.trim().length > 0).map((item) => item.trim())
    : []

  /** Разобранные адреса установщика: мусор и не-http(s) отбрасываются сразу. */
  const paths = []
  for (const raw of source) {
    let url
    try {
      url = new URL(raw)
    } catch {
      continue
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') continue
    paths.push(url)
  }
  if (paths.length === 0) return []

  /** Origin-кандидаты в порядке обхода, затем собственные origin адресов. */
  const origins = []
  const seenOrigins = new Set()
  const pushOrigin = (value) => {
    const origin = originOf(value)
    if (origin === null) return
    const key = origin.toLowerCase()
    if (seenOrigins.has(key)) return
    seenOrigins.add(key)
    origins.push(origin)
  }
  if (Array.isArray(endpoints)) {
    for (const item of endpoints) pushOrigin(item)
  }
  if (useAlternates !== false) {
    for (const url of paths) pushOrigin(url.origin)
  }

  /** @type {string[]} */
  const out = []
  const seen = new Set()
  for (const origin of origins) {
    for (const url of paths) {
      const mirrored = `${origin}${url.pathname}${url.search}`
      const key = mirrored.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push(mirrored)
    }
  }
  return out
}
