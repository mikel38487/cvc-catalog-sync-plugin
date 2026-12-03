import { Config, isVolatileReference } from '../../lib/config.js'

const WRITE = Symbol.for('cosmokit.volatile.write')

/** Имитировать фиксацию volatile-ссылок Loader перед завершением ConfigEditor.edit. */
export function reconcileConfig(active, raw, emit) {
  const paths = []
  function visit(current, next, path) {
    for (const [key, value] of Object.entries(next)) {
      const target = current[key]
      const nextPath = [...path, key]
      if (isVolatileReference(value)) {
        target[WRITE](value.get())
        paths.push(nextPath)
      } else if (value !== null && typeof value === 'object') {
        visit(target, value, nextPath)
      }
    }
  }
  visit(active, Config(raw), [])
  emit('loader/volatile-update', paths)
}
