/**
 * Манифест пакета: диапазон совместимости DSH должен лежать там, куда его
 * читает DSH (`engines.dsh` рядом с `engines.node`), и покрывать проверенные
 * линии 0.2.2, 0.3 и 0.4, но не линию 0.5.0 (включая prerelease).
 *
 * DSH проверяет диапазон через `semver.satisfies(..., { includePrerelease: true })`,
 * поэтому prerelease-версии участвуют в сравнении.
 *
 * Запуск: node --test test/manifest.test.mjs
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

/** Разобрать версию на числовое ядро и prerelease-идентификаторы. */
function parseVersion(value) {
  const [core, ...rest] = String(value).split('-')
  const pre = rest.length > 0 ? rest.join('-').split('.') : []
  return { core: core.split('.').map(Number), pre }
}

/** Сравнить две semver-версии; возвращает -1, 0 или 1. */
function compareVersions(left, right) {
  const a = parseVersion(left)
  const b = parseVersion(right)
  for (let index = 0; index < 3; index += 1) {
    if (a.core[index] !== b.core[index]) return a.core[index] < b.core[index] ? -1 : 1
  }
  if (a.pre.length === 0 || b.pre.length === 0) {
    if (a.pre.length === b.pre.length) return 0
    return a.pre.length === 0 ? 1 : -1
  }
  const length = Math.max(a.pre.length, b.pre.length)
  for (let index = 0; index < length; index += 1) {
    if (a.pre[index] === undefined) return -1
    if (b.pre[index] === undefined) return 1
    const aNumber = /^\d+$/.test(a.pre[index])
    const bNumber = /^\d+$/.test(b.pre[index])
    if (aNumber && bNumber) {
      const difference = Number(a.pre[index]) - Number(b.pre[index])
      if (difference !== 0) return difference < 0 ? -1 : 1
    } else if (a.pre[index] !== b.pre[index]) {
      return a.pre[index] < b.pre[index] ? -1 : 1
    }
  }
  return 0
}

/** Проверить простой диапазон из компараторов `>=`, `>`, `<=`, `<`, `=`. */
function inRange(version, range) {
  for (const token of range.trim().split(/\s+/)) {
    const match = /^(>=|<=|>|<|=)?(.+)$/.exec(token)
    assert.ok(match, `unsupported range token: ${token}`)
    const order = compareVersions(version, match[2])
    const operator = match[1] ?? '='
    if (operator === '>=' && order < 0) return false
    if (operator === '>' && order <= 0) return false
    if (operator === '<=' && order > 0) return false
    if (operator === '<' && order >= 0) return false
    if (operator === '=' && order !== 0) return false
  }
  return true
}

test('диапазон DSH объявлен в top-level engines.dsh, а не в dsh.engines', () => {
  assert.equal(typeof manifest.engines?.dsh, 'string')
  assert.equal(manifest.engines.node, '>=20')
  assert.equal(manifest.dsh?.engines, undefined)
})

test('диапазон DSH покрывает 0.2.2-rc.3, 0.3.x и 0.4.x, но не линию 0.5.0', () => {
  const range = manifest.engines.dsh
  for (const version of ['0.2.2-rc.3', '0.2.2', '0.3.0-rc.1', '0.3.0', '0.4.0-rc.1', '0.4.0', '0.4.9']) {
    assert.equal(inRange(version, range), true, `${version} must be inside ${range}`)
  }
  for (const version of ['0.2.2-rc.2', '0.5.0-alpha.1', '0.5.0-rc.1', '0.5.0']) {
    assert.equal(inRange(version, range), false, `${version} must be outside ${range}`)
  }
})

test('версия пакета и lock-файла совпадают', () => {
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'))
  assert.equal(lock.version, manifest.version)
  assert.equal(lock.packages[''].version, manifest.version)
  assert.equal(lock.packages[''].engines.dsh, manifest.engines.dsh)
})
