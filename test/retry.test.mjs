import test from 'node:test'
import assert from 'node:assert/strict'

import {
  MAX_RETRIES,
  isRetryableError,
  retriesOf,
  withRetries,
} from '../lib/retry.js'
import { CvcApiError } from '../lib/cvc-api.js'

test('retriesOf ограничивает число дополнительных попыток [0, 10]', () => {
  assert.equal(MAX_RETRIES, 10)
  assert.equal(retriesOf(0), 0)
  assert.equal(retriesOf(5), 5)
  assert.equal(retriesOf(2.9), 2)
  assert.equal(retriesOf(-3), 0)
  assert.equal(retriesOf(99), 10)
  for (const bad of [undefined, null, NaN, Infinity, '3', true, {}, []]) {
    assert.equal(retriesOf(bad), 0, `не число: ${String(bad)}`)
  }
})

test('isRetryableError повторяет только временные сетевые сбои и 5xx/Cloudflare', () => {
  for (const code of ['network', 'timeout']) {
    assert.equal(isRetryableError(new CvcApiError(code, 'x')), true, code)
  }
  for (const status of [502, 503, 504, 520, 525, 530]) {
    assert.equal(isRetryableError(new CvcApiError('http', 'x', { status })), true, `HTTP ${status}`)
  }
  for (const error of [
    new CvcApiError('aborted', 'cancelled'),
    new CvcApiError('unauthorized', 'no', { status: 401 }),
    new CvcApiError('unauthorized', 'no', { status: 403 }),
    new CvcApiError('http', 'rate', { status: 429 }),
    new CvcApiError('http', 'bad', { status: 400 }),
    new CvcApiError('http', 'other', { status: 501 }),
    new CvcApiError('http', 'other', { status: 531 }),
    new CvcApiError('invalid-json', 'bad json'),
    new CvcApiError('invalid-payload', 'bad payload'),
    Object.assign(new Error('aborted'), { name: 'AbortError', code: 'ECONNRESET' }),
    null,
    undefined,
    'network',
    {},
  ]) {
    assert.equal(isRetryableError(error), false, `не повторять: ${String(error?.code ?? error)}`)
  }
})

test('withRetries: успех с первой попытки не делает лишних запросов', async () => {
  const seen = []
  const out = await withRetries({
    retries: 5,
    run: async (attempt) => {
      seen.push(attempt)
      return 'ok'
    },
  })
  assert.deepEqual(out, { value: 'ok', attempts: 1 })
  assert.deepEqual(seen, [0])
})

test('withRetries: повторяет временные сбои на том же замыкании и получает только номер попытки', async () => {
  const baseURL = 'https://ru.cheapvibecode.ru/v1'
  const seen = []
  const out = await withRetries({
    retries: 5,
    run: async (arg) => {
      seen.push(arg)
      assert.equal(typeof arg, 'number', 'аргумент — номер попытки, а не адрес домена')
      if (seen.length < 3) throw new CvcApiError('network', 'connect timeout')
      return baseURL
    },
  })
  assert.deepEqual(seen, [0, 1, 2])
  assert.deepEqual(out, { value: baseURL, attempts: 3 })
})

test('withRetries: исчерпание бюджета бросает исходную ошибку без endpointReport', async () => {
  const failure = new CvcApiError('http', 'bad gateway', { status: 503 })
  let calls = 0
  await assert.rejects(
    withRetries({
      retries: 2,
      run: async () => {
        calls += 1
        throw failure
      },
    }),
    (error) => {
      assert.equal(error, failure, 'пробрасывается та же ошибка без обёртки')
      assert.equal('endpointReport' in error, false)
      return true
    },
  )
  assert.equal(calls, 3, '1 + 2 попытки и стоп')
})

test('withRetries: 401, 403, 400 и битый JSON не повторяются даже при retries: 10', async () => {
  for (const error of [
    new CvcApiError('unauthorized', 'bad key', { status: 401 }),
    new CvcApiError('unauthorized', 'forbidden', { status: 403 }),
    new CvcApiError('http', 'bad request', { status: 400 }),
    new CvcApiError('invalid-json', 'broken'),
  ]) {
    let calls = 0
    await assert.rejects(
      withRetries({
        retries: 10,
        run: async () => {
          calls += 1
          throw error
        },
      }),
      (got) => got === error,
    )
    assert.equal(calls, 1)
  }
})

test('withRetries: внешняя отмена прекращает цикл сразу', async () => {
  const controller = new AbortController()
  let calls = 0
  await assert.rejects(
    withRetries({
      retries: 5,
      signal: controller.signal,
      run: async () => {
        calls += 1
        controller.abort()
        throw new CvcApiError('network', 'socket closed')
      },
    }),
  )
  assert.equal(calls, 1, 'после abort повторной попытки нет')

  const before = new AbortController()
  before.abort()
  let beforeCalls = 0
  await assert.rejects(
    withRetries({
      retries: 5,
      signal: before.signal,
      run: async () => {
        beforeCalls += 1
      },
    }),
  )
  assert.equal(beforeCalls, 0, 'уже отменённый signal не пускает даже первую попытку')
})

test('withRetries: без retries по умолчанию одна попытка, run обязателен', async () => {
  let calls = 0
  await assert.rejects(
    withRetries({
      run: async () => {
        calls += 1
        throw new CvcApiError('network', 'down')
      },
    }),
  )
  assert.equal(calls, 1)
  await assert.rejects(withRetries({}), /run must be a function/)
})
