/**
 * Экспериментальный перехват сетевых ошибок запросов к модели.
 *
 * Штатный ретрай DSH/pi-ai повторяет запрос к тому же `baseURL`, поэтому
 * падение одного домена CVC (наблюдение от 2026-12-16:
 * `Connect Timeout Error (attempted address: ru.cheapvibecode.ru:443)
 * (UND_ERR_CONNECT_TIMEOUT)`) обрывает сессию, хотя второй домен жив.
 *
 * Проверено по исходникам DSH 0.3 / pi-ai: `dsh-llm-pi-ai` →
 * `openai-completions` → `new OpenAI({ baseURL, fetch: undefined })`, а OpenAI
 * SDK берёт `globalThis.fetch` при создании клиента на каждый стрим и вызывает
 * его как `fetch(url, init)` со строкой-адресом и JSON-строкой в `init.body`.
 * Поэтому обёртка над глобальным `fetch` — единственная точка, где домен можно
 * поменять, не трогая профильный патч.
 *
 * Границы вмешательства (сознательно узкие):
 *
 * - только inference-запросы к доменам CVC: хост совпадает с одним из
 *   кандидатов, а путь заканчивается на `/chat/completions`, `/responses` или
 *   `/messages`. Каталог, баланс, установщики и чужие хосты не трогаются;
 * - только ошибки фазы установления соединения (fetch reject с сетевым кодом).
 *   Полученный ответ, ошибка в середине стрима и HTTP 4xx/5xx пробрасываются
 *   как есть — ими занимается штатный retry DSH;
 * - только переотправляемые тела. `ReadableStream` и async-iterable читаются
 *   один раз, поэтому такой запрос уходит в оригинальный `fetch` без повтора;
 * - `init.signal.aborted` прекращает обход немедленно;
 * - сохранённый `baseURL` маршрута и конфиг не меняются, ключи не логируются.
 *
 * При повторе адрес переносится на базу следующего кандидата: если путь запроса
 * начинается с базы одного из кандидатов (origin + путь, например `/custom/v1`),
 * она целиком заменяется на базу цели, а остаток пути, query и hash сохраняются.
 * Если база не опознана, подменяется только origin.
 *
 * Обёртка снимается при выключении `providers.modelFallback` и при остановке
 * плагина, и только если на глобальном `fetch` всё ещё она: чужую обёртку
 * (другой плагин) снимать нельзя. Каждая установка создаёт новую функцию и
 * захватывает своего соседа по цепочке (`next`) замыканием на момент установки,
 * поэтому chaining сохраняется и после повторной установки поверх чужой
 * обёртки, а снятая обёртка, которую всё ещё кто-то держит, остаётся прозрачной.
 *
 * @module cvc-catalog-sync-plugin/lib/model-fallback
 */
import { domainOf, originOf, retriesOf } from './fallback.js'

/** Пути inference-запросов, которые разрешено перехватывать. */
export const INFERENCE_SUFFIXES = Object.freeze(['/chat/completions', '/responses', '/messages'])

/**
 * Сетевые коды фазы установления соединения.
 *
 * `UND_ERR_CONNECT_TIMEOUT` — то, чем undici отвечает на таймаут подключения;
 * остальные — обычные коды `node:net`/`node:dns` в `error.cause`.
 */
export const NETWORK_ERROR_CODES = Object.freeze([
  'UND_ERR_CONNECT_TIMEOUT',
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ENETUNREACH',
  'EHOSTUNREACH',
  'ETIMEDOUT',
])

/** Глубина поиска `code` по цепочке `cause`: undici вкладывает ошибку не в корень. */
const CAUSE_DEPTH = 5

/** Число доменов в отчёте: больше не помещается в полезную строку интерфейса. */
const ATTEMPT_LIMIT = 24

/**
 * Машинный код ошибки по цепочке `cause`.
 * @param {unknown} error
 * @returns {string} код или пустая строка.
 */
export function errorCode(error) {
  let current = error
  for (let depth = 0; depth < CAUSE_DEPTH && current !== null && current !== undefined; depth += 1) {
    const code = /** @type {any} */ (current).code
    if (typeof code === 'string' && code.length > 0) return code
    current = /** @type {any} */ (current).cause
  }
  return ''
}

/**
 * Сетевая ли это ошибка фазы подключения.
 *
 * Код ищется и в `cause`, и в тексте: часть обёрток теряет `cause`, но оставляет
 * `(UND_ERR_CONNECT_TIMEOUT)` в сообщении. Внешняя отмена сетевым сбоем не
 * считается — её запрашивал пользователь.
 *
 * @param {unknown} error
 * @returns {boolean}
 */
export function isConnectError(error) {
  if (error === null || typeof error !== 'object') return false
  if (/** @type {any} */ (error).name === 'AbortError') return false
  const code = errorCode(error)
  if (NETWORK_ERROR_CODES.includes(code)) return true
  const message = /** @type {any} */ (error).message
  if (typeof message !== 'string' || message.length === 0) return false
  return NETWORK_ERROR_CODES.some((known) => message.includes(known))
}

/**
 * Можно ли отправить тело запроса повторно.
 *
 * Строка, `ArrayBuffer`, любое TypedArray/Buffer/DataView, `URLSearchParams`,
 * `Blob` и `FormData` переотправляемы. `ReadableStream` и async-iterable
 * читаются один раз, поэтому с ними повтор невозможен.
 *
 * @param {unknown} body — `init.body`.
 * @returns {boolean}
 */
export function isReplayableBody(body) {
  if (body === undefined || body === null) return true
  if (typeof body === 'string') return true
  if (typeof ArrayBuffer !== 'undefined' && body instanceof ArrayBuffer) return true
  if (ArrayBuffer.isView(body)) return true
  if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) return true
  if (typeof Blob !== 'undefined' && body instanceof Blob) return true
  if (typeof FormData !== 'undefined' && body instanceof FormData) return true
  return false
}

/**
 * Хосты кандидатов в нижнем регистре.
 * @param {readonly string[]} candidates
 * @returns {string[]}
 */
export function candidateHosts(candidates) {
  const hosts = []
  if (!Array.isArray(candidates)) return hosts
  for (const candidate of candidates) {
    const origin = originOf(candidate)
    if (origin === null) continue
    try {
      const host = new URL(origin).hostname.toLowerCase()
      if (host.length > 0 && !hosts.includes(host)) hosts.push(host)
    } catch {
      // Нечитаемый origin не создаёт кандидата.
    }
  }
  return hosts
}

/**
 * Inference-запрос к домену CVC.
 *
 * Оба условия обязательны: без проверки пути обёртка трогала бы `/models` и
 * `/balance`, а без проверки хоста — любой чужой провайдер.
 *
 * @param {unknown} url — адрес запроса.
 * @param {readonly string[]} hosts — хосты кандидатов.
 * @returns {boolean}
 */
export function isInferenceRequest(url, hosts) {
  if (typeof url !== 'string' || url.length === 0) return false
  if (!Array.isArray(hosts) || hosts.length === 0) return false
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false
  const path = parsed.pathname.toLowerCase()
  if (!INFERENCE_SUFFIXES.some((suffix) => path.endsWith(suffix))) return false
  return hosts.includes(parsed.hostname.toLowerCase())
}

/**
 * База адреса кандидата: origin и путь без хвостовых слэшей.
 *
 * `https://host/custom/v1/` → `{ origin: 'https://host', pathname: '/custom/v1' }`,
 * `https://host` → `{ origin: 'https://host', pathname: '' }`.
 *
 * @param {unknown} value
 * @returns {{ origin: string, pathname: string } | null}
 */
export function parseBase(value) {
  const origin = originOf(value)
  if (origin === null) return null
  try {
    let pathname = new URL(String(value).trim()).pathname
    while (pathname.length > 1 && pathname.endsWith('/')) pathname = pathname.slice(0, -1)
    return { origin, pathname: pathname === '/' ? '' : pathname }
  } catch {
    return null
  }
}

/**
 * Кандидат, чья база является префиксом адреса запроса.
 *
 * Возвращает остаток пути после базы: именно он переносится на нового
 * кандидата. `null`, если ни один кандидат не подходит (например, запрос
 * собран без `/v1`, хотя кандидат его содержит).
 *
 * @param {string} url — адрес запроса.
 * @param {readonly string[]} candidates — адреса кандидатов.
 * @returns {{ base: { origin: string, pathname: string }, rest: string } | null}
 */
export function matchingBase(url, candidates) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (!Array.isArray(candidates)) return null
  for (const candidate of candidates) {
    const base = parseBase(candidate)
    if (base === null || base.origin !== parsed.origin) continue
    if (base.pathname.length > 0 && !parsed.pathname.startsWith(`${base.pathname}/`)
      && parsed.pathname !== base.pathname) continue
    return { base, rest: parsed.pathname.slice(base.pathname.length) }
  }
  return null
}

/**
 * Перенести запрос на адрес другого кандидата.
 *
 * Сначала пробуется честная подстановка базы: если адрес запроса начинается с
 * базы одного из кандидатов (`origin` + путь, например `/custom/v1`), эта база
 * заменяется на базу целевого кандидата, а остаток пути, query и hash
 * сохраняются. Так endpoint с нестандартным путём не теряет свой префикс.
 *
 * Если база не опознана, остаётся прежняя подмена origin: путь сохраняется
 * как есть, потому что OpenAI SDK уже собрал его из своего `baseURL`.
 *
 * @param {string} url — исходный адрес запроса.
 * @param {string} baseURL — адрес кандидата.
 * @param {readonly string[]} [candidates] — весь список кандидатов.
 * @returns {string} новый адрес или исходный, если подмена невозможна.
 */
export function replaceOrigin(url, baseURL, candidates) {
  const target = parseBase(baseURL)
  if (target === null) return url
  try {
    const parsed = new URL(url)
    const match = matchingBase(url, Array.isArray(candidates) ? candidates : [])
    if (match !== null) {
      const next = `${target.origin}${target.pathname}${match.rest}${parsed.search}${parsed.hash}`
      return next === url ? url : next
    }
    if (parsed.origin === target.origin) return url
    return `${target.origin}${parsed.pathname}${parsed.search}${parsed.hash}`
  } catch {
    return url
  }
}

/**
 * @typedef {{
 *   at: string,
 *   configuredDomain: string,
 *   usedDomain: string,
 *   fallback: boolean,
 *   ok: boolean,
 *   attempts: Array<{ domain: string, ok: boolean, error?: string }>,
 *   error?: string,
 * }} ModelRequestReport
 */

/**
 * Создать перехватчик глобального `fetch` для inference-запросов к CVC.
 *
 * Кандидаты, число попыток и момент снятия обёртки читаются при каждом запросе,
 * поэтому volatile-правка конфига применяется без перезапуска плагина.
 *
 * @param {{
 *   candidates?: () => readonly string[],
 *   retries?: () => unknown,
 *   target?: { fetch?: unknown },
 *   now?: () => string,
 *   log?: (level: 'info' | 'warn' | 'error', message: string) => void,
 * }} [options]
 * @returns {{
 *   install: () => () => void,
 *   dispose: () => void,
 *   installed: () => boolean,
 *   report: () => ModelRequestReport | null,
 *   reset: () => void,
 * }}
 */
export function createModelFallback(options = {}) {
  const readCandidates = typeof options.candidates === 'function' ? options.candidates : () => []
  const readRetries = typeof options.retries === 'function' ? options.retries : () => 0
  const target = options.target !== null && typeof options.target === 'object' ? options.target : globalThis
  const now = typeof options.now === 'function' ? options.now : () => new Date().toISOString()
  const log = typeof options.log === 'function' ? options.log : () => {}

  /**
   * Состояние одной установки обёртки.
   *
   * `next` захватывается замыканием в момент `install()` и никогда не
   * перечитывается: это единственное, что мешает бесконечной рекурсии. Если
   * между нашим снятием и повторной установкой `globalThis.fetch` обернул чужой
   * плагин, общий для всех обёрток оригинал указывал бы на чужую обёртку, а та —
   * на нашу старую функцию, и запрос ходил бы по кругу, не дойдя до сети.
   *
   * @typedef {{ fn: typeof fetch, next: typeof fetch, disposed: boolean }} WrapperState
   */

  /** Действующая обёртка; `null`, пока перехват не установлен. */
  let active = null
  /** @type {ModelRequestReport | null} */
  let lastReport = null

  /** Кандидаты без падения: чтение конфига не должно ронять чужой запрос. */
  function safeCandidates() {
    try {
      const list = readCandidates()
      return Array.isArray(list) ? list.filter((item) => typeof item === 'string') : []
    } catch {
      return []
    }
  }

  /** Короткое машинное описание ошибки: без текста, а значит и без ключей. */
  function errorTag(error) {
    const code = errorCode(error)
    if (code.length > 0) return code
    const name = error instanceof Error ? error.name : ''
    return name.length > 0 ? name : 'error'
  }

  /** Запомнить отчёт, обрезав список попыток до читаемого размера. */
  function remember(report) {
    lastReport = { ...report, attempts: report.attempts.slice(0, ATTEMPT_LIMIT) }
  }

  /** Обход доменов для одного inference-запроса. */
  async function rotate(state, url, init, list) {
    const signal = init?.signal instanceof AbortSignal ? init.signal : undefined
    const budget = 1 + retriesOf(readRetries())
    const configuredDomain = domainOf(list[0])
    /** @type {Array<{ domain: string, ok: boolean, error?: string }>} */
    const attempts = []
    let lastError = null

    for (let attempt = 0; attempt < budget; attempt += 1) {
      // Отмену уважает и первая итерация: повторять отменённый запрос нельзя.
      if (attempt > 0 && signal?.aborted === true) break
      const next = attempt === 0 ? url : replaceOrigin(url, list[attempt % list.length], list)
      const domain = domainOf(next)
      try {
        const response = await state.next(next, init)
        // Фолбэк — это смена домена, а не смена попытки: один кандидат,
        // ответивший со второго раза, остался на том же домене.
        const fallback = attempt > 0 && domain !== configuredDomain
        remember({
          at: now(),
          configuredDomain,
          usedDomain: domain,
          fallback,
          ok: true,
          attempts: [...attempts, { domain, ok: true }],
        })
        if (fallback) log('warn', `model request recovered via ${domain} after ${attempt} failed attempt(s)`)
        return response
      } catch (error) {
        attempts.push({ domain, ok: false, error: errorTag(error) })
        lastError = error
        if (signal?.aborted === true) break
        if (!isConnectError(error)) break
      }
    }

    remember({
      at: now(),
      configuredDomain,
      usedDomain: '',
      fallback: false,
      ok: false,
      attempts,
      error: errorTag(lastError),
    })
    throw lastError
  }

  /**
   * Тело обёртки одной конкретной установки.
   *
   * Всё, что не похоже на inference-запрос CVC, уходит в `state.next`. Снятая
   * обёртка прозрачна: чужой плагин мог сохранить на неё ссылку и вызывать уже
   * после нашего `dispose()`, и такой вызов обязан дойти до сети, не
   * перехватываясь и не портя отчёт.
   *
   * @param {WrapperState} state
   */
  function intercepted(state, input, init) {
    if (state.disposed) return state.next(input, init)
    // `Request` переотправить нельзя, не прочитав его тело, поэтому он не
    // перехватывается вовсе: штатный путь важнее экспериментального.
    if (typeof input !== 'string' && !(typeof URL !== 'undefined' && input instanceof URL)) {
      return state.next(input, init)
    }
    const url = String(input)
    const list = safeCandidates()
    if (list.length === 0) return state.next(input, init)
    if (!isInferenceRequest(url, candidateHosts(list))) return state.next(input, init)
    if (!isReplayableBody(init?.body)) return state.next(input, init)
    return rotate(state, url, init, list)
  }

  /**
   * Поставить обёртку. Повторная установка ничего не делает.
   *
   * Каждая установка создаёт новую функцию-обёртку со своим `next`, равным
   * `target.fetch` на этот момент, — включая чужую обёртку, если она появилась
   * после нашего предыдущего снятия.
   *
   * @returns {() => void} disposer.
   */
  function install() {
    if (active !== null) return dispose
    const nextFetch = target.fetch
    if (typeof nextFetch !== 'function') return () => {}
    /** @type {WrapperState} */
    const state = { fn: null, next: nextFetch, disposed: false }
    state.fn = function fetch(input, init) {
      return intercepted(state, input, init)
    }
    active = state
    target.fetch = state.fn
    return dispose
  }

  /**
   * Снять текущую обёртку, только если на целевом `fetch` всё ещё она.
   *
   * Обёртка помечается снятой, но её функция и её `next` остаются живы: чужой
   * плагин мог запомнить на неё ссылку и вызывать после нашего снятия. Такой
   * вызов проходит дальше по цепочке прозрачно, без перехвата и без отчёта.
   */
  function dispose() {
    if (active === null) return
    const state = active
    active = null
    state.disposed = true
    if (target.fetch === state.fn) target.fetch = state.next
  }

  return {
    install,
    dispose,
    installed: () => active !== null,
    report: () => lastReport,
    reset() {
      lastReport = null
    },
  }
}
