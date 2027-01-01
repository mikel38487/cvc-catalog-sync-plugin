/**
 * Повторы одного и того же запроса на тот же адрес без смены домена.
 *
 * Плагин обращается только к `baseURL` маршрута из профиля: выбор лучшего
 * домена CheapVibeCode и переключение между доменами при сбоях сети — задача
 * официального CheapCode Helper (https://github.com/itsmepicus/cheapcode-helper),
 * а не этого плагина. `withRetries` лишь повторяет операцию на том же адресе,
 * когда сбой временный, и никогда не получает от вызывающего списка адресов.
 *
 * @module cvc-catalog-sync-plugin/lib/retry
 */

/** Верхняя граница `providers.retries`: больше — почти непрерывные повторы. */
export const MAX_RETRIES = 10

/** Коды `CvcApiError`, которые имеет смысл повторить на том же адресе. */
export const RETRYABLE_CODES = Object.freeze(['network', 'timeout'])

/** Статусы апстрима, которые считаются временным сбоем. */
export const RETRYABLE_STATUS = Object.freeze([502, 503, 504])

/** Диапазон статусов Cloudflare «origin недоступен» — тоже временный сбой. */
export const CLOUDFLARE_STATUS_MIN = 520
export const CLOUDFLARE_STATUS_MAX = 530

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

/**
 * Повторять ли ошибку на том же адресе.
 *
 * Только `network`, `timeout` и HTTP 502/503/504/520–530. Отмена, 401/403,
 * прочие 4xx, битый JSON и ошибки конфигурации пробрасываются сразу.
 *
 * @param {unknown} error
 * @returns {boolean}
 */
export function isRetryableError(error) {
  if (error === null || (typeof error !== 'object' && typeof error !== 'function')) return false
  if (/** @type {any} */ (error).name === 'AbortError') return false
  const code = /** @type {any} */ (error).code
  if (typeof code === 'string' && RETRYABLE_CODES.includes(code)) return true
  const status = /** @type {any} */ (error).status
  if (typeof status !== 'number' || !Number.isFinite(status)) return false
  if (RETRYABLE_STATUS.includes(status)) return true
  return status >= CLOUDFLARE_STATUS_MIN && status <= CLOUDFLARE_STATUS_MAX
}

/**
 * Выполнить `run` с повторами на том же адресе.
 *
 * `run(attempt)` получает только номер попытки (`0, 1, …`), но не адрес:
 * адрес захвачен замыканием вызывающего кода и смениться не может. Возвращает
 * `{ value, attempts }` (`attempts` — число сделанных попыток). При
 * неповторяемой ошибке или исчерпании бюджета бросает исходную ошибку как есть.
 * Внешняя отмена `signal` останавливает цикл немедленно.
 *
 * @param {{
 *   retries?: unknown,
 *   signal?: AbortSignal | null,
 *   run: (attempt: number) => Promise<any>,
 * }} options
 * @returns {Promise<{ value: any, attempts: number }>}
 */
export async function withRetries(options) {
  const run = options?.run
  if (typeof run !== 'function') throw new TypeError('withRetries: run must be a function')
  const budget = 1 + retriesOf(options.retries)
  const signal = options.signal instanceof AbortSignal ? options.signal : undefined

  let lastError = null
  for (let attempt = 0; attempt < budget; attempt += 1) {
    if (signal?.aborted === true) {
      if (lastError !== null) throw lastError
      signal.throwIfAborted()
    }
    try {
      const value = await run(attempt)
      return { value, attempts: attempt + 1 }
    } catch (error) {
      lastError = error
      if (!isRetryableError(error)) throw error
      if (signal?.aborted === true) throw error
    }
  }
  throw lastError
}
