/**
 * Обход доменов CheapVibeCode: порядок кандидатов, классификация ошибок,
 * бюджет попыток, отчёт и зеркала адресов установщика.
 *
 * Сети здесь нет: `run` — подделка, которая бросает нужную `CvcApiError`.
 * Проверяется именно правило обхода, а не транспорт.
 *
 * Запуск: node --test test/fallback.test.mjs
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { CvcApiError } from '../lib/cvc-api.js'
import {
  ATTEMPT_ERROR_LIMIT,
  MAX_RETRIES,
  RETRYABLE_CODES,
  attemptErrorText,
  createEndpointReport,
  domainOf,
  endpointCandidates,
  isRetryableError,
  mirrorInstallerUrls,
  normalizeEndpoint,
  originOf,
  retriesOf,
  sameEndpoint,
  withEndpointFallback,
} from '../lib/fallback.js'

const RU = 'https://ru.cheapvibecode.ru/v1'
const PLAIN = 'https://cheapvibecode.ru/v1'
const KEY = 'sk-live-secret-value'

/** Ошибка апстрима нужного кода и статуса. */
function apiError(code, status, message = 'upstream refused') {
  return new CvcApiError(code, message, status === undefined ? {} : { status })
}

/**
 * `run`, который отдаёт по одному результату из очереди и запоминает адреса.
 * @param {Array<() => any>} queue
 */
function queuedRun(queue) {
  const calls = []
  const run = async (baseURL, attempt) => {
    calls.push({ baseURL, attempt })
    const next = queue.shift()
    if (next === undefined) throw new Error('unexpected attempt')
    return next()
  }
  run.calls = calls
  return run
}

// --------------------------------------------------------------- кандидаты

test('endpointCandidates: адрес маршрута первым, затем endpoints без повторов', () => {
  assert.deepEqual(endpointCandidates(RU, [RU, PLAIN]), [RU, PLAIN])
  assert.deepEqual(endpointCandidates(RU, [PLAIN, RU, PLAIN]), [RU, PLAIN])
  assert.deepEqual(endpointCandidates(RU, []), [RU], 'без списка доменов остаётся адрес маршрута')
  assert.deepEqual(endpointCandidates(RU, undefined), [RU])
})

test('endpointCandidates: хвостовой слэш и регистр не создают второго кандидата', () => {
  assert.deepEqual(endpointCandidates(`${RU}/`, [RU, 'HTTPS://RU.CHEAPVIBECODE.RU/v1']), [`${RU}/`])
  assert.deepEqual(endpointCandidates('https://a.example/v1', ['https://a.example/v1/']), ['https://a.example/v1'])
})

test('endpointCandidates: мусорные и не-http(s) адреса не становятся кандидатами', () => {
  assert.deepEqual(endpointCandidates(RU, ['ftp://x/v1', 'not a url', '', null, 42, PLAIN]), [RU, PLAIN])
  assert.deepEqual(endpointCandidates('ftp://x/v1', [PLAIN]), [PLAIN], 'невалидный адрес маршрута пропускается')
  assert.deepEqual(endpointCandidates('', []), [], 'валидных адресов нет вовсе')
})

test('endpointCandidates: useAlternates=false оставляет только адрес маршрута', () => {
  assert.deepEqual(endpointCandidates(RU, [RU, PLAIN], false), [RU])
  assert.deepEqual(endpointCandidates('', [PLAIN], false), [], 'запасные адреса без текущего не берутся')
  assert.deepEqual(endpointCandidates(RU, [PLAIN], true), [RU, PLAIN], 'умолчание по-прежнему включает запасные')
})

test('normalizeEndpoint, domainOf, originOf и sameEndpoint', () => {
  assert.equal(normalizeEndpoint(`  ${RU}  `), RU)
  assert.equal(normalizeEndpoint('ftp://x/v1'), null)
  assert.equal(normalizeEndpoint(42), null)
  assert.equal(domainOf(RU), 'ru.cheapvibecode.ru')
  assert.equal(domainOf('https://RU.CheapVibeCode.RU/v1/'), 'ru.cheapvibecode.ru')
  assert.equal(domainOf('nope'), '')
  assert.equal(domainOf(undefined), '')
  assert.equal(originOf(RU), 'https://ru.cheapvibecode.ru')
  assert.equal(originOf('ftp://x/v1'), null)
  assert.equal(sameEndpoint(RU, `${RU}/`), true)
  assert.equal(sameEndpoint(RU, 'https://RU.cheapvibecode.ru/v1'), true)
  assert.equal(sameEndpoint(RU, PLAIN), false)
  assert.equal(sameEndpoint('', ''), false, 'пустой адрес не совпадает сам с собой')
  assert.equal(sameEndpoint(RU, undefined), false)
})

test('retriesOf: целое в [0, MAX_RETRIES], иначе 0', () => {
  assert.equal(retriesOf(0), 0)
  assert.equal(retriesOf(5), 5)
  assert.equal(retriesOf(MAX_RETRIES), MAX_RETRIES)
  assert.equal(retriesOf(MAX_RETRIES + 3), MAX_RETRIES)
  assert.equal(retriesOf(-2), 0)
  assert.equal(retriesOf(2.9), 2)
  assert.equal(retriesOf('five'), 0)
  assert.equal(retriesOf(undefined), 0)
})

// ------------------------------------------------------- классификация ошибок

test('повторяются только сетевые и временные сбои', () => {
  assert.deepEqual([...RETRYABLE_CODES], ['network', 'timeout'])
  assert.equal(isRetryableError(apiError('network')), true)
  assert.equal(isRetryableError(apiError('timeout')), true)
  for (const status of [502, 503, 504, 520, 521, 524, 530]) {
    assert.equal(isRetryableError(apiError('http', status)), true, `HTTP ${status} повторяется`)
  }
})

test('не повторяются отмена, авторизация, прочие 4xx/5xx и ошибки конфигурации', () => {
  for (const code of ['aborted', 'unauthorized', 'invalid-json', 'invalid-payload', 'no-key', 'invalid-base-url', 'levels-unavailable', 'no-route']) {
    assert.equal(isRetryableError(apiError(code)), false, `${code} не повторяется`)
  }
  for (const status of [400, 401, 403, 404, 429, 500, 501, 519, 531]) {
    assert.equal(isRetryableError(apiError('http', status)), false, `HTTP ${status} не повторяется`)
  }
  assert.equal(isRetryableError(new Error('plain failure')), false)
  assert.equal(isRetryableError(null), false)
  assert.equal(isRetryableError('network'), false, 'строка ошибкой не считается')
})

// -------------------------------------------------------------------- обход

test('ru-домен не ответил — запрос уходит на второй домен, отчёт полный', async () => {
  const run = queuedRun([
    () => { throw apiError('timeout', undefined, `Connect Timeout Error (attempted address: ru.cheapvibecode.ru:443) (UND_ERR_CONNECT_TIMEOUT)`) },
    () => [{ id: 'm-a' }],
  ])
  const { value, report } = await withEndpointFallback({
    configuredBaseURL: RU,
    endpoints: [RU, PLAIN],
    retries: 5,
    run,
  })
  assert.deepEqual(value, [{ id: 'm-a' }])
  assert.deepEqual(run.calls.map((call) => call.baseURL), [RU, PLAIN])
  assert.deepEqual(report, {
    configuredBaseURL: RU,
    usedBaseURL: PLAIN,
    usedDomain: 'cheapvibecode.ru',
    fallback: true,
    attempts: [
      { baseURL: RU, domain: 'ru.cheapvibecode.ru', ok: false, code: 'timeout', error: 'Connect Timeout Error (attempted address: ru.cheapvibecode.ru:443) (UND_ERR_CONNECT_TIMEOUT)' },
      { baseURL: PLAIN, domain: 'cheapvibecode.ru', ok: true },
    ],
  })
})

test('обычный ответ первого домена — одна попытка и fallback: false', async () => {
  const run = queuedRun([() => 1])
  const { report } = await withEndpointFallback({ configuredBaseURL: RU, endpoints: [RU, PLAIN], retries: 5, run })
  assert.equal(run.calls.length, 1)
  assert.equal(report.usedDomain, 'ru.cheapvibecode.ru')
  assert.equal(report.fallback, false)
  assert.equal(report.attempts.length, 1)
})

test('неповторяемая ошибка пробрасывается сразу, без обхода доменов', async () => {
  const run = queuedRun([() => { throw apiError('unauthorized', 403) }])
  await assert.rejects(
    withEndpointFallback({ configuredBaseURL: RU, endpoints: [RU, PLAIN], retries: 5, run }),
    (error) => {
      assert.equal(error.code, 'unauthorized')
      assert.equal(error.status, 403)
      assert.equal(error.endpointReport.attempts.length, 1, 'второй домен не пробовался')
      assert.equal(error.endpointReport.usedBaseURL, null)
      assert.equal(error.endpointReport.usedDomain, '')
      return true
    },
  )
  assert.equal(run.calls.length, 1)
})

test('исчерпание бюджета: последняя ошибка с отчётом, код и статус сохранены', async () => {
  const run = queuedRun([
    () => { throw apiError('timeout') },
    () => { throw apiError('network') },
    () => { throw apiError('http', 503) },
  ])
  await assert.rejects(
    withEndpointFallback({ configuredBaseURL: RU, endpoints: [RU, PLAIN], retries: 2, run }),
    (error) => {
      assert.equal(error.code, 'http', 'бросается последняя ошибка')
      assert.equal(error.status, 503)
      assert.deepEqual(error.endpointReport.attempts.map((attempt) => attempt.domain), [
        'ru.cheapvibecode.ru',
        'cheapvibecode.ru',
        'ru.cheapvibecode.ru',
      ], 'кандидаты берутся по кругу')
      assert.equal(error.endpointReport.usedBaseURL, null)
      assert.equal(error.endpointReport.fallback, false)
      return true
    },
  )
  assert.equal(run.calls.length, 3, 'бюджет — 1 + retries')
})

test('retries = 0 даёт ровно одну попытку даже при двух доменах', async () => {
  const run = queuedRun([() => { throw apiError('network') }])
  await assert.rejects(withEndpointFallback({ configuredBaseURL: RU, endpoints: [RU, PLAIN], retries: 0, run }))
  assert.equal(run.calls.length, 1)
})

test('useAlternates=false: повторяет только текущий адрес, фолбэком не считается', async () => {
  const run = queuedRun([
    () => { throw apiError('timeout') },
    () => { throw apiError('network') },
    () => 'ok',
  ])
  const { value, report } = await withEndpointFallback({
    configuredBaseURL: RU,
    endpoints: [RU, PLAIN],
    retries: 3,
    useAlternates: false,
    run,
  })
  assert.equal(value, 'ok')
  assert.deepEqual(run.calls.map(({ baseURL }) => baseURL), [RU, RU, RU], 'запасной домен не пробуется')
  assert.equal(report.fallback, false)
  assert.equal(report.usedDomain, 'ru.cheapvibecode.ru')
  assert.equal(report.attempts.length, 3)
})

test('один кандидат получает те же 1 + retries попыток', async () => {
  const run = queuedRun([
    () => { throw apiError('timeout') },
    () => { throw apiError('timeout') },
    () => 'ok',
  ])
  const { value, report } = await withEndpointFallback({ configuredBaseURL: RU, endpoints: [RU], retries: 5, run })
  assert.equal(value, 'ok')
  assert.equal(run.calls.length, 3)
  assert.equal(report.fallback, false, 'домен тот же — фолбэка не было')
  assert.equal(report.attempts.length, 3)
})

test('внешняя отмена прекращает обход немедленно', async () => {
  const controller = new AbortController()
  const run = queuedRun([() => {
    controller.abort()
    throw apiError('network')
  }])
  await assert.rejects(
    withEndpointFallback({ configuredBaseURL: RU, endpoints: [RU, PLAIN], retries: 5, signal: controller.signal, run }),
    (error) => {
      assert.equal(error.code, 'network', 'бросается ошибка попытки, а не выдуманная')
      assert.equal(error.endpointReport.attempts.length, 1)
      return true
    },
  )
  assert.equal(run.calls.length, 1, 'после отмены следующий домен не пробовался')
})

test('отмена до первой попытки бросает штатный AbortError', async () => {
  const controller = new AbortController()
  controller.abort()
  const run = queuedRun([])
  await assert.rejects(
    withEndpointFallback({ configuredBaseURL: RU, endpoints: [RU], retries: 5, signal: controller.signal, run }),
    (error) => error.name === 'AbortError',
  )
  assert.equal(run.calls.length, 0)
})

test('без валидных кандидатов запрос делается один раз с исходным адресом', async () => {
  const run = queuedRun([() => { throw apiError('invalid-base-url') }])
  await assert.rejects(withEndpointFallback({ configuredBaseURL: 'not a url', endpoints: [], retries: 5, run }))
  assert.deepEqual(run.calls.map((call) => call.baseURL), ['not a url'])
})

test('run обязателен: без него — TypeError, а не молчаливый успех', async () => {
  await assert.rejects(withEndpointFallback({ configuredBaseURL: RU }), TypeError)
})

// ------------------------------------------------------------- секрет в отчёте

test('ключ не попадает в тексты ошибок отчёта', async () => {
  const run = queuedRun([
    () => { throw apiError('unauthorized', 401, `invalid api key ${KEY}`) },
  ])
  await assert.rejects(
    withEndpointFallback({ configuredBaseURL: RU, endpoints: [RU], retries: 0, secret: KEY, run }),
    (error) => {
      assert.equal(JSON.stringify(error.endpointReport).includes(KEY), false, 'ключа в отчёте нет')
      assert.match(error.endpointReport.attempts[0].error, /\*\*\*/)
      return true
    },
  )
})

test('длинный текст ошибки обрезается до читаемого размера', () => {
  const long = 'x'.repeat(ATTEMPT_ERROR_LIMIT + 50)
  const text = attemptErrorText(new Error(long))
  assert.ok(text.length <= ATTEMPT_ERROR_LIMIT + 1, 'обрезка работает')
  assert.equal(attemptErrorText('not an error'), 'not an error')
  assert.equal(attemptErrorText(undefined), '')
})

// ------------------------------------------------------------------- отчёт

test('createEndpointReport терпит пустой вход', () => {
  const report = createEndpointReport({ configuredBaseURL: '', usedBaseURL: null, attempts: [] })
  assert.deepEqual(report, { configuredBaseURL: '', usedBaseURL: null, usedDomain: '', fallback: false, attempts: [] })
})

// ------------------------------------------------------- зеркала установщика

test('mirrorInstallerUrls: обход по доменам, порядок задаёт список кандидатов', () => {
  assert.deepEqual(
    mirrorInstallerUrls(['https://ru.cheapvibecode.ru/idhw', 'https://ru.cheapvibecode.ru/idhl'], [RU, PLAIN]),
    [
      'https://ru.cheapvibecode.ru/idhw',
      'https://ru.cheapvibecode.ru/idhl',
      'https://cheapvibecode.ru/idhw',
      'https://cheapvibecode.ru/idhl',
    ],
    'сначала все пути на домене маршрута, затем на запасном',
  )
  assert.deepEqual(
    mirrorInstallerUrls(['https://ru.cheapvibecode.ru/idhw', 'https://ru.cheapvibecode.ru/idhl'], [PLAIN, RU]),
    [
      'https://cheapvibecode.ru/idhw',
      'https://cheapvibecode.ru/idhl',
      'https://ru.cheapvibecode.ru/idhw',
      'https://ru.cheapvibecode.ru/idhl',
    ],
    'после ручного переключения первым идёт новый домен',
  )
})

test('mirrorInstallerUrls: query сохраняется, повторы и мусор отбрасываются', () => {
  assert.deepEqual(
    mirrorInstallerUrls(['https://ru.cheapvibecode.ru/idhw?v=2'], [PLAIN, PLAIN]),
    ['https://cheapvibecode.ru/idhw?v=2', 'https://ru.cheapvibecode.ru/idhw?v=2'],
  )
  // `https://a/v1` — тот же origin, что и у адреса установщика: зеркала не будет.
  assert.deepEqual(mirrorInstallerUrls(['https://a/idhw'], [RU, 'https://a/v1']), [
    'https://ru.cheapvibecode.ru/idhw',
    'https://a/idhw',
  ])
  assert.deepEqual(mirrorInstallerUrls(['ftp://a/idhw', 'nope', ''], [PLAIN]), [])
  assert.deepEqual(mirrorInstallerUrls([], [PLAIN]), [])
  assert.deepEqual(mirrorInstallerUrls(undefined, undefined), [])
})

test('mirrorInstallerUrls без кандидатов возвращает собственные origin адресов', () => {
  assert.deepEqual(mirrorInstallerUrls(['https://ru.cheapvibecode.ru/idhw'], []), ['https://ru.cheapvibecode.ru/idhw'])
  assert.deepEqual(mirrorInstallerUrls(['https://ru.cheapvibecode.ru/idhw'], undefined), ['https://ru.cheapvibecode.ru/idhw'])
  assert.deepEqual(
    mirrorInstallerUrls(['https://ru.cheapvibecode.ru/idhw'], ['ftp://x', 'nope']),
    ['https://ru.cheapvibecode.ru/idhw'],
    'мусорные кандидаты не создают origin',
  )
})

test('mirrorInstallerUrls: useAlternates=false не добавляет origin из installerUrls', () => {
  assert.deepEqual(
    mirrorInstallerUrls(['https://ru.cheapvibecode.ru/idhw', 'https://ru.cheapvibecode.ru/idhl'], [PLAIN], false),
    ['https://cheapvibecode.ru/idhw', 'https://cheapvibecode.ru/idhl'],
    'текущий домен маршрута — единственный источник зеркал',
  )
  assert.deepEqual(mirrorInstallerUrls(['https://ru.cheapvibecode.ru/idhw'], [], false), [])
  assert.deepEqual(mirrorInstallerUrls(['https://ru.cheapvibecode.ru/idhw'], undefined, false), [])
})
