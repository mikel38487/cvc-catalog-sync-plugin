/**
 * Экспериментальный перехват сетевых ошибок запросов к модели.
 *
 * Проверяются границы вмешательства: какие запросы перехватываются, какие
 * ошибки повторяются, что тело-поток не переотправляется, что отмена
 * прекращает обход и что обёртка корректно снимается, не ломая чужую.
 *
 * Запуск: node --test test/model-fallback.test.mjs
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  INFERENCE_SUFFIXES,
  NETWORK_ERROR_CODES,
  candidateHosts,
  createModelFallback,
  errorCode,
  isConnectError,
  isInferenceRequest,
  isReplayableBody,
  matchingBase,
  parseBase,
  replaceOrigin,
} from '../lib/model-fallback.js'

const RU = 'https://ru.cheapvibecode.ru/v1'
const PLAIN = 'https://cheapvibecode.ru/v1'
const KEY = 'sk-live-secret-value'
const CHAT = 'https://ru.cheapvibecode.ru/v1/chat/completions'

/** Ошибка undici: код в `cause`, как это и бывает у реального fetch. */
function connectTimeoutError(address = 'ru.cheapvibecode.ru:443') {
  const cause = new Error(`Connect Timeout Error (attempted address: ${address}) (UND_ERR_CONNECT_TIMEOUT)`)
  cause.code = 'UND_ERR_CONNECT_TIMEOUT'
  const error = new TypeError('fetch failed')
  error.cause = cause
  return error
}

/** Ошибка с кодом прямо на корне. */
function codedError(code, name = 'Error') {
  const error = new Error(`${code} while connecting`)
  error.code = code
  error.name = name
  return error
}

/**
 * Песочница с поддельным `fetch`: запоминает вызовы и отдаёт ответы по очереди.
 * @param {Array<() => any>} queue — по одному результату на вызов.
 * @param {{ target?: object }} [options]
 */
function sandbox(queue, options = {}) {
  const calls = []
  const target = options.target ?? {}
  target.fetch = async (input, init) => {
    calls.push({ url: String(input), init })
    const next = queue.shift()
    if (next === undefined) throw new Error('unexpected fetch')
    return next()
  }
  return { calls, target }
}

/** Ответ-заготовка: достаточно статуса и пустого тела. */
function ok(status = 200) {
  return () => ({ ok: status < 400, status })
}

// ------------------------------------------------------------- классификация

test('errorCode ищет код по цепочке cause', () => {
  assert.equal(errorCode(codedError('ECONNREFUSED')), 'ECONNREFUSED')
  assert.equal(errorCode(connectTimeoutError()), 'UND_ERR_CONNECT_TIMEOUT')
  assert.equal(errorCode(new Error('plain')), '')
  assert.equal(errorCode(null), '')
  // Циклическая цепочка не должна вешать проверку.
  const deep = { cause: { cause: { cause: { cause: { cause: { cause: { code: 'ETIMEDOUT' } } } } } } }
  assert.equal(errorCode(deep), '')
})

test('isConnectError узнаёт сетевые коды из списка', () => {
  assert.deepEqual([...NETWORK_ERROR_CODES], [
    'UND_ERR_CONNECT_TIMEOUT', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN',
    'ENETUNREACH', 'EHOSTUNREACH', 'ETIMEDOUT',
  ])
  assert.equal(isConnectError(connectTimeoutError()), true)
  for (const code of NETWORK_ERROR_CODES) {
    assert.equal(isConnectError(codedError(code)), true, `${code} повторяется`)
  }
})

test('isConnectError узнаёт код и в тексте ошибки без cause', () => {
  const error = new TypeError('Connect Timeout Error (attempted address: ru.cheapvibecode.ru:443) (UND_ERR_CONNECT_TIMEOUT)')
  assert.equal(isConnectError(error), true)
})

test('isConnectError не считает сбоем подключения отмену, HTTP и мусор', () => {
  assert.equal(isConnectError(codedError('ECONNREFUSED', 'AbortError')), false, 'отмену не повторяем')
  assert.equal(isConnectError(Object.assign(new Error('HTTP 500'), { status: 500 })), false)
  assert.equal(isConnectError(new Error('invalid json')), false)
  assert.equal(isConnectError(null), false)
  assert.equal(isConnectError('ECONNREFUSED'), false)
})

test('isReplayableBody: строки и буферы можно, потоки нельзя', () => {
  assert.equal(isReplayableBody(undefined), true)
  assert.equal(isReplayableBody(null), true)
  assert.equal(isReplayableBody('{"model":"x"}'), true)
  assert.equal(isReplayableBody(new ArrayBuffer(8)), true)
  assert.equal(isReplayableBody(new Uint8Array([1, 2])), true)
  assert.equal(isReplayableBody(Buffer.from('x')), true)
  assert.equal(isReplayableBody(new URLSearchParams({ a: '1' })), true)
  assert.equal(isReplayableBody(new Blob(['x'])), true)
  assert.equal(isReplayableBody(new FormData()), true)
  assert.equal(isReplayableBody(new ReadableStream()), false)
  assert.equal(isReplayableBody({ [Symbol.asyncIterator]: async function* () {} }), false)
  assert.equal(isReplayableBody(() => {}), false)
})

test('isInferenceRequest: только inference-пути на доменах CVC', () => {
  const hosts = candidateHosts([RU, PLAIN])
  assert.deepEqual(hosts, ['ru.cheapvibecode.ru', 'cheapvibecode.ru'])
  for (const suffix of INFERENCE_SUFFIXES) {
    assert.equal(isInferenceRequest(`https://ru.cheapvibecode.ru/v1${suffix}`, hosts), true, suffix)
    assert.equal(isInferenceRequest(`https://cheapvibecode.ru${suffix}`, hosts), true, `${suffix} без /v1`)
  }
  assert.equal(isInferenceRequest('https://ru.cheapvibecode.ru/v1/models', hosts), false, 'каталог не трогаем')
  assert.equal(isInferenceRequest('https://ru.cheapvibecode.ru/v1/balance', hosts), false)
  assert.equal(isInferenceRequest('https://ru.cheapvibecode.ru/idhw', hosts), false)
  assert.equal(isInferenceRequest('https://api.openai.com/v1/chat/completions', hosts), false, 'чужой хост')
  assert.equal(isInferenceRequest('ftp://ru.cheapvibecode.ru/v1/chat/completions', hosts), false)
  assert.equal(isInferenceRequest('not a url', hosts), false)
  assert.equal(isInferenceRequest(CHAT, []), false, 'без кандидатов ничего не перехватывается')
})

test('candidateHosts отбрасывает нечитаемые адреса', () => {
  assert.deepEqual(candidateHosts(['ftp://x', 'nope', RU, RU, PLAIN]), ['ru.cheapvibecode.ru', 'cheapvibecode.ru'])
  assert.deepEqual(candidateHosts(undefined), [])
})

test('replaceOrigin меняет только origin, путь и query сохраняются', () => {
  assert.equal(replaceOrigin(CHAT, PLAIN), 'https://cheapvibecode.ru/v1/chat/completions')
  assert.equal(replaceOrigin('https://ru.cheapvibecode.ru/v1/responses?stream=1#x', PLAIN), 'https://cheapvibecode.ru/v1/responses?stream=1#x')
  assert.equal(replaceOrigin(CHAT, RU), CHAT, 'тот же origin — адрес не меняется')
  assert.equal(replaceOrigin(CHAT, 'not a url'), CHAT, 'нечитаемый кандидат ничего не ломает')
  assert.equal(replaceOrigin('not a url', PLAIN), 'not a url')
})

// ------------------------------------------------------------------ перехват

test('ru-домен не ответил на запрос модели — повтор на втором домене', async () => {
  const { calls, target } = sandbox([
    () => { throw connectTimeoutError() },
    ok(),
  ])
  const fallback = createModelFallback({ target, candidates: () => [RU, PLAIN], retries: () => 5 })
  const dispose = fallback.install()
  const response = await target.fetch(CHAT, { method: 'POST', body: '{"model":"m"}', headers: { authorization: `Bearer ${KEY}` } })
  dispose()

  assert.equal(response.status, 200)
  assert.deepEqual(calls.map((call) => call.url), [CHAT, 'https://cheapvibecode.ru/v1/chat/completions'])
  assert.deepEqual(calls[1].init.headers, { authorization: `Bearer ${KEY}` }, 'заголовки и тело переданы как есть')
  const report = fallback.report()
  assert.equal(report.ok, true)
  assert.equal(report.configuredDomain, 'ru.cheapvibecode.ru')
  assert.equal(report.usedDomain, 'cheapvibecode.ru')
  assert.equal(report.fallback, true)
  assert.deepEqual(report.attempts, [
    { domain: 'ru.cheapvibecode.ru', ok: false, error: 'UND_ERR_CONNECT_TIMEOUT' },
    { domain: 'cheapvibecode.ru', ok: true },
  ])
  assert.equal(JSON.stringify(report).includes(KEY), false, 'ключа в отчёте нет')
})

test('успех на первом домене — одна попытка и fallback: false', async () => {
  const { calls, target } = sandbox([ok()])
  const fallback = createModelFallback({ target, candidates: () => [RU, PLAIN], retries: () => 5 })
  fallback.install()
  await target.fetch(CHAT, { method: 'POST', body: '{}' })
  fallback.dispose()
  assert.equal(calls.length, 1)
  assert.equal(fallback.report().fallback, false)
  assert.equal(fallback.report().usedDomain, 'ru.cheapvibecode.ru')
})

test('HTTP-ответ и не-сетевая ошибка не повторяются', async () => {
  const httpFailure = sandbox([ok(500)], {})
  const first = createModelFallback({ target: httpFailure.target, candidates: () => [RU, PLAIN], retries: () => 5 })
  first.install()
  assert.equal((await httpFailure.target.fetch(CHAT, {})).status, 500, 'ответ 500 отдаётся как есть')
  first.dispose()
  assert.equal(httpFailure.calls.length, 1)

  const thrown = sandbox([() => { throw new TypeError('invalid json in body') }])
  const second = createModelFallback({ target: thrown.target, candidates: () => [RU, PLAIN], retries: () => 5 })
  second.install()
  await assert.rejects(thrown.target.fetch(CHAT, {}), /invalid json/)
  second.dispose()
  assert.equal(thrown.calls.length, 1, 'не-сетевая ошибка проброшена сразу')
  assert.equal(second.report().ok, false)
  assert.equal(second.report().error, 'TypeError')
})

test('исчерпание бюджета: последняя ошибка пробрасывается', async () => {
  const { calls, target } = sandbox([
    () => { throw codedError('ECONNREFUSED') },
    () => { throw codedError('ECONNREFUSED') },
    () => { throw codedError('ECONNREFUSED') },
  ])
  const fallback = createModelFallback({ target, candidates: () => [RU, PLAIN], retries: () => 2 })
  fallback.install()
  await assert.rejects(target.fetch(CHAT, {}), /ECONNREFUSED/)
  fallback.dispose()
  assert.deepEqual(calls.map((call) => call.url), [
    CHAT,
    'https://cheapvibecode.ru/v1/chat/completions',
    CHAT,
  ], 'кандидаты берутся по кругу, всего 1 + retries попыток')
  const report = fallback.report()
  assert.equal(report.ok, false)
  assert.equal(report.usedDomain, '')
  assert.equal(report.error, 'ECONNREFUSED')
  assert.equal(report.attempts.length, 3)
})

test('отмена сигнала прекращает обход', async () => {
  const controller = new AbortController()
  const { calls, target } = sandbox([() => {
    controller.abort()
    throw codedError('ECONNREFUSED')
  }])
  const fallback = createModelFallback({ target, candidates: () => [RU, PLAIN], retries: () => 5 })
  fallback.install()
  await assert.rejects(target.fetch(CHAT, { signal: controller.signal }), /ECONNREFUSED/)
  fallback.dispose()
  assert.equal(calls.length, 1, 'отменённый запрос не повторяется')
})

test('тело-поток отправляется один раз: переотправить его нельзя', async () => {
  const { calls, target } = sandbox([
    () => { throw codedError('ECONNREFUSED') },
  ])
  const fallback = createModelFallback({ target, candidates: () => [RU, PLAIN], retries: () => 5 })
  fallback.install()
  await assert.rejects(target.fetch(CHAT, { method: 'POST', body: new ReadableStream() }))
  fallback.dispose()
  assert.equal(calls.length, 1, 'поток не перечитывался')
  assert.equal(fallback.report(), null, 'неперехваченный запрос не создаёт отчёт')
})

test('запросы каталога, баланса и чужих хостов не перехватываются', async () => {
  const { calls, target } = sandbox([ok(), ok(), ok()])
  const fallback = createModelFallback({ target, candidates: () => [RU, PLAIN], retries: () => 5 })
  fallback.install()
  await target.fetch('https://ru.cheapvibecode.ru/v1/models', {})
  await target.fetch('https://ru.cheapvibecode.ru/v1/balance', {})
  await target.fetch('https://api.openai.com/v1/chat/completions', {})
  fallback.dispose()
  assert.deepEqual(calls.map((call) => call.url), [
    'https://ru.cheapvibecode.ru/v1/models',
    'https://ru.cheapvibecode.ru/v1/balance',
    'https://api.openai.com/v1/chat/completions',
  ])
  assert.equal(fallback.report(), null)
})

test('Request и URL принимаются: Request идёт в оригинал, URL перехватывается', async () => {
  const { calls, target } = sandbox([
    ok(),
    () => { throw codedError('ECONNREFUSED') },
    ok(),
  ])
  const fallback = createModelFallback({ target, candidates: () => [RU, PLAIN], retries: () => 5 })
  fallback.install()
  const request = { url: CHAT, method: 'POST' }
  assert.equal((await target.fetch(request, {})).status, 200, 'объект-запрос не ломается')
  assert.equal(calls.length, 1, 'Request не переотправляется')
  assert.equal((await target.fetch(new URL(CHAT), { method: 'POST', body: '{}' })).status, 200)
  fallback.dispose()
  assert.deepEqual(calls.slice(1).map((call) => call.url), [
    CHAT,
    'https://cheapvibecode.ru/v1/chat/completions',
  ])
})

test('без fetch обёртка не ставится, без кандидатов запрос идёт в оригинал', async () => {
  const empty = createModelFallback({ target: {}, candidates: () => [RU] })
  const dispose = empty.install()
  assert.equal(typeof dispose, 'function', 'disposer есть, даже когда оборачивать нечего')
  assert.equal(empty.installed(), false)
  dispose()

  const { calls, target } = sandbox([ok()])
  const fallback = createModelFallback({ target, candidates: () => [], retries: () => 5 })
  fallback.install()
  assert.equal(fallback.installed(), true, 'обёртка поставлена, но вмешиваться ей не во что')
  await target.fetch(CHAT, {})
  assert.equal(calls.length, 1)
  assert.equal(fallback.report(), null, 'неперехваченный запрос не создаёт отчёт')
  fallback.dispose()
})

test('обёртка снимается и не трогает чужую, поставленную поверх', async () => {
  const { calls, target } = sandbox([ok(), ok()])
  const fallback = createModelFallback({ target, candidates: () => [RU, PLAIN], retries: () => 0 })
  const original = target.fetch
  fallback.install()
  const ours = target.fetch
  assert.notEqual(ours, original)

  // Другой плагин поставил свою обёртку поверх нашей.
  let outer = 0
  const outerWrapper = (...args) => {
    outer += 1
    return ours(...args)
  }
  target.fetch = outerWrapper
  fallback.dispose()
  assert.equal(target.fetch, outerWrapper, 'чужая обёртка не снята')
  await target.fetch(CHAT, {})
  assert.equal(outer, 1)
  assert.equal(calls.length, 1)

  fallback.install()
  fallback.dispose()
  assert.equal(target.fetch, outerWrapper, 'сняли только себя, chaining сохранён')
})

test('повторная установка не создаёт вторую обёртку', async () => {
  const { calls, target } = sandbox([ok()])
  const fallback = createModelFallback({ target, candidates: () => [RU, PLAIN] })
  const first = fallback.install()
  const wrapper = target.fetch
  fallback.install()
  assert.equal(target.fetch, wrapper)
  await target.fetch(CHAT, {})
  assert.equal(calls.length, 1)
  first()
  first()
  assert.equal(fallback.installed(), false)
})

test('кандидаты и retries читаются при каждом запросе (volatile-конфиг)', async () => {
  const { calls, target } = sandbox([
    () => { throw codedError('ECONNREFUSED') },
    () => { throw codedError('ECONNREFUSED') },
    ok(),
  ])
  let retries = 0
  let candidates = [RU]
  const fallback = createModelFallback({ target, candidates: () => candidates, retries: () => retries })
  fallback.install()
  await assert.rejects(target.fetch(CHAT, {}), /ECONNREFUSED/)
  assert.equal(calls.length, 1, 'retries = 0 — одна попытка')

  retries = 2
  candidates = [RU, PLAIN]
  assert.equal((await target.fetch(CHAT, {})).status, 200)
  fallback.dispose()
  assert.deepEqual(calls.slice(1).map((call) => call.url), [
    CHAT,
    'https://cheapvibecode.ru/v1/chat/completions',
  ], 'новый retries и новый список доменов подхвачены без переустановки')
})

test('падение чтения кандидатов не роняет чужой запрос', async () => {
  const { calls, target } = sandbox([ok()])
  const fallback = createModelFallback({
    target,
    candidates: () => { throw new Error('configEditor is unavailable') },
  })
  fallback.install()
  assert.equal((await target.fetch(CHAT, {})).status, 200)
  fallback.dispose()
  assert.equal(calls.length, 1)
  assert.equal(fallback.report(), null)
})

test('reset забывает последний отчёт', async () => {
  const { target } = sandbox([ok()])
  const fallback = createModelFallback({ target, candidates: () => [RU] })
  fallback.install()
  await target.fetch(CHAT, {})
  assert.ok(fallback.report() !== null)
  fallback.reset()
  assert.equal(fallback.report(), null)
  fallback.dispose()
})

test('обёртка ставится и снимается на globalThis, не ломая цепочку', async () => {
  const previous = globalThis.fetch
  const calls = []
  const stub = async (input) => {
    calls.push(String(input))
    return { ok: true, status: 200 }
  }
  globalThis.fetch = stub
  const fallback = createModelFallback({ candidates: () => [RU, PLAIN], retries: () => 5 })
  try {
    const dispose = fallback.install()
    assert.equal(fallback.installed(), true)
    assert.notEqual(globalThis.fetch, stub, 'глобальный fetch подменён')
    assert.equal((await globalThis.fetch(CHAT, {})).status, 200)
    dispose()
    assert.equal(globalThis.fetch, stub, 'после снятия глобальный fetch прежний')
    assert.deepEqual(calls, [CHAT], 'сохранённый оригинал вызван')
  } finally {
    globalThis.fetch = previous
  }
  assert.equal(fallback.installed(), false)
})

// ------------------------------------------- регрессия: рекурсия после reinstall

test('повторный install поверх чужой обёртки доходит до сети без рекурсии', async () => {
  const { calls, target } = sandbox([ok()])
  const fallback = createModelFallback({ target, candidates: () => [RU, PLAIN], retries: () => 5 })

  fallback.install()
  const firstWrapper = target.fetch

  // Чужой плагин оборачивает нашу обёртку, пока мы сняты.
  let outerCalls = 0
  const outer = (input, init) => {
    outerCalls += 1
    return firstWrapper(input, init)
  }
  target.fetch = outer
  fallback.dispose()
  assert.equal(target.fetch, outer, 'чужая обёртка не снята')

  // Повторная установка: next новой обёртки — чужая, а не общая ячейка.
  fallback.install()
  assert.notEqual(target.fetch, outer)
  const response = await target.fetch(CHAT, { method: 'POST', body: '{}' })
  assert.equal(response.status, 200)
  assert.equal(outerCalls, 1, 'чужая обёртка вызвана ровно один раз')
  assert.equal(calls.length, 1, 'настоящий fetch достигнут, запрос не зациклился')
  assert.deepEqual(calls.map((call) => call.url), [CHAT])
  assert.equal(fallback.report().usedDomain, 'ru.cheapvibecode.ru')

  fallback.dispose()
  assert.equal(target.fetch, outer, 'после финального снятия на месте чужая обёртка')
})

test('снятая обёртка прозрачна: не перехватывает, не повторяет и не пишет отчёт', async () => {
  const { calls, target } = sandbox([ok()])
  const fallback = createModelFallback({ target, candidates: () => [RU, PLAIN], retries: () => 5 })
  fallback.install()
  const wrapper = target.fetch
  fallback.dispose()
  fallback.reset()

  // Чужой код всё ещё держит ссылку на нашу функцию и вызывает её.
  assert.equal((await wrapper(CHAT, {})).status, 200)
  assert.equal(calls.length, 1, 'запрос прошёл насквозь одной попыткой')
  assert.equal(fallback.report(), null, 'отчёт снятой обёрткой не пишется')
  assert.equal(fallback.installed(), false)
})

test('каждая установка захватывает своего соседа по цепочке', async () => {
  const { calls, target } = sandbox([ok(), ok()])
  const fallback = createModelFallback({ target, candidates: () => [RU], retries: () => 0 })
  const real = target.fetch

  fallback.install()
  const firstWrapper = target.fetch
  fallback.dispose()
  assert.equal(target.fetch, real)

  const middle = (input, init) => {
    calls.push({ url: `middle:${String(input)}`, init })
    return real(input, init)
  }
  target.fetch = middle
  fallback.install()
  await target.fetch(CHAT, {})
  fallback.dispose()

  assert.equal(target.fetch, middle, 'сняли только себя')
  assert.deepEqual(calls.map((call) => call.url), [`middle:${CHAT}`, CHAT], 'вторая обёртка зовёт middle, а тот — сеть')
})

// --------------------------------------------------------- признак фолбэка

test('один кандидат: успех со второй попытки фолбэком не считается', async () => {
  const { calls, target } = sandbox([
    () => { throw codedError('ECONNREFUSED') },
    ok(),
  ])
  const fallback = createModelFallback({ target, candidates: () => [RU], retries: () => 3 })
  fallback.install()
  assert.equal((await target.fetch(CHAT, {})).status, 200)
  fallback.dispose()
  assert.deepEqual(calls.map((call) => call.url), [CHAT, CHAT], 'повтор на том же домене')
  const report = fallback.report()
  assert.equal(report.fallback, false, 'домен не сменился — фолбэка не было')
  assert.equal(report.usedDomain, 'ru.cheapvibecode.ru')
  assert.equal(report.attempts.length, 2)
})

test('два кандидата с одинаковым доменом: повтор есть, фолбэка нет', async () => {
  const { calls, target } = sandbox([
    () => { throw codedError('ECONNREFUSED') },
    ok(),
  ])
  const fallback = createModelFallback({ target, candidates: () => [RU, 'https://ru.cheapvibecode.ru/alt/v1'], retries: () => 2 })
  fallback.install()
  assert.equal((await target.fetch(CHAT, {})).status, 200)
  fallback.dispose()
  assert.equal(calls.length, 2)
  assert.equal(fallback.report().fallback, false, 'домен тот же, хотя кандидат другой')
  assert.equal(fallback.report().usedDomain, 'ru.cheapvibecode.ru')
})

// --------------------------------------------------- база с нестандартным путём

test('parseBase и matchingBase разбирают базу кандидата', () => {
  assert.deepEqual(parseBase('https://a.example/custom/v1/'), { origin: 'https://a.example', pathname: '/custom/v1' })
  assert.deepEqual(parseBase('https://a.example/v1'), { origin: 'https://a.example', pathname: '/v1' })
  assert.deepEqual(parseBase('https://a.example'), { origin: 'https://a.example', pathname: '' })
  assert.equal(parseBase('ftp://a.example/v1'), null)
  assert.equal(parseBase(undefined), null)

  assert.deepEqual(matchingBase('https://a.example/v1/chat/completions', ['https://a.example/v1']), {
    base: { origin: 'https://a.example', pathname: '/v1' },
    rest: '/chat/completions',
  })
  assert.deepEqual(matchingBase('https://a.example/chat/completions', ['https://a.example']), {
    base: { origin: 'https://a.example', pathname: '' },
    rest: '/chat/completions',
  })
  assert.equal(matchingBase('https://a.example/v1x/chat/completions', ['https://a.example/v1']), null, 'префикс не по границе сегмента')
  assert.equal(matchingBase('https://b.example/v1/chat/completions', ['https://a.example/v1']), null, 'чужой origin')
  assert.equal(matchingBase('nope', ['https://a.example/v1']), null)
})

test('replaceOrigin подставляет базу кандидата с нестандартным путём', () => {
  const custom = 'https://cheapvibecode.ru/custom/v1'
  assert.equal(
    replaceOrigin('https://ru.cheapvibecode.ru/v1/chat/completions?stream=1#h', custom, [RU, custom]),
    'https://cheapvibecode.ru/custom/v1/chat/completions?stream=1#h',
    'базовый путь кандидата не потерян',
  )
  assert.equal(
    replaceOrigin('https://ru.cheapvibecode.ru/v1/chat/completions', PLAIN, [RU, PLAIN]),
    'https://cheapvibecode.ru/v1/chat/completions',
    'обычный случай не изменился',
  )
  // База не опознана — прежняя подмена origin.
  assert.equal(
    replaceOrigin('https://ru.cheapvibecode.ru/chat/completions', custom, [RU]),
    'https://cheapvibecode.ru/chat/completions',
  )
  assert.equal(replaceOrigin(CHAT, RU, [RU]), CHAT, 'тот же кандидат — адрес не меняется')
  assert.equal(replaceOrigin(CHAT, 'not a url', [RU]), CHAT)
})

test('ротация на кандидата с другим базовым путём сохраняет остаток пути', async () => {
  const custom = 'https://cheapvibecode.ru/custom/v1'
  const { calls, target } = sandbox([
    () => { throw codedError('ECONNREFUSED') },
    ok(),
  ])
  const fallback = createModelFallback({ target, candidates: () => [RU, custom], retries: () => 2 })
  fallback.install()
  assert.equal((await target.fetch(CHAT, { method: 'POST', body: '{}' })).status, 200)
  fallback.dispose()
  assert.deepEqual(calls.map((call) => call.url), [
    CHAT,
    'https://cheapvibecode.ru/custom/v1/chat/completions',
  ])
  assert.equal(fallback.report().fallback, true)
})
