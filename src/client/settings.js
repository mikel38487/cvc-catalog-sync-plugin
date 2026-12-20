/**
 * Страница настроек плагина: три переключателя функций, automatic domain
 * fallback и группы параметров.
 *
 * Разметка выросла из страницы 1.0.0: те же поля, тот же порядок кнопок и тот
 * же блок «последний прогон». Добавлены переключатели функций, поэтому страница
 * одновременно и настройка, и единственный выключатель плагина.
 *
 * Данные страница берёт только из стора (`GET /cvc/state`, ответ
 * `PUT /cvc/config`); своих запросов она не делает.
 *
 * @module cvc-catalog-sync-plugin/client/settings
 */

import React from 'react'
import {
  FEATURE_ITEMS,
  GROUPS,
  FIELD_LIST,
  createDraft,
  defaultsDraft,
  draftToConfig,
  fieldsOfGroup,
  isDirty,
  validateDraft,
  withFeature,
  withField,
} from './config-form.js'

const h = React.createElement

/** Текст ошибки из исключения. */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/** Поле формы: подпись, подсказка и контрол. */
function Field({ label, hint, children }) {
  return h('div', { className: 'cvc2-field' },
    h('div', null,
      h('div', { className: 'cvc2-label' }, label),
      hint ? h('div', { className: 'cvc2-hint' }, hint) : null,
    ),
    h('div', { className: 'cvc2-control' }, children),
  )
}

/** Текстовая строка. */
function TextInput({ value, onChange, placeholder }) {
  return h('input', {
    type: 'text',
    value: value ?? '',
    placeholder,
    spellCheck: false,
    autoComplete: 'off',
    onChange: (event) => onChange(event.target.value),
  })
}

/** Числовое поле: пустое значение не ломает форму, а уходит в проверку. */
function NumberInput({ value, onChange, min, max, step }) {
  return h('input', {
    type: 'number',
    value: Number.isFinite(value) ? String(value) : '',
    min,
    max,
    step,
    onChange: (event) => {
      const raw = event.target.value
      onChange(raw === '' ? Number.NaN : Number(raw))
    },
  })
}

/** Список строк: по одной на строку, как в 1.0.0. */
function ListInput({ value, onChange }) {
  return h('textarea', {
    value: Array.isArray(value) ? value.join('\n') : '',
    spellCheck: false,
    onChange: (event) => onChange(event.target.value.split('\n').map((line) => line.trim()).filter(Boolean)),
  })
}

/**
 * Переключатель с ролью `switch`.
 *
 * `aria-checked` обязателен: без него экранный диктор читает кнопку как
 * «кнопка», а не как «переключатель, включено/выключено».
 */
function Switch({ checked, onChange, label, feature }) {
  return h('div', { className: 'cvc2-row' },
    h('button', {
      type: 'button',
      role: 'switch',
      'aria-checked': checked === true,
      'aria-label': label,
      className: 'cvc2-switch',
      'data-on': checked === true,
      'data-feature': feature,
      onClick: () => onChange(checked !== true),
    }),
    h('span', { className: 'cvc2-muted' }, checked === true ? label : ' '),
  )
}

/** Список как одна строка, без пустых значений. */
function joinList(list) {
  return Array.isArray(list) && list.length > 0 ? list.join(', ') : ''
}

/**
 * Имя хоста адреса: подпись кнопки переключения домена.
 *
 * Нечитаемый адрес показывается как есть — кнопка обязана существовать и для
 * значения, которое хост отдал не URL, иначе домен нельзя переключить.
 *
 * @param {unknown} value - базовый адрес.
 * @returns {string} hostname или исходная строка.
 */
export function hostnameOf(value) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text.length === 0) return ''
  try {
    const host = new URL(text).hostname
    return host.length > 0 ? host : text
  } catch {
    return text
  }
}

/**
 * Совпадают ли два базовых адреса.
 *
 * Хвостовой слэш и регистр не различают домены: кнопка шлёт адрес из списка
 * `providers.endpoints`, а маршрут хранит его в том виде, в каком его записали.
 *
 * @param {unknown} left
 * @param {unknown} right
 * @returns {boolean}
 */
export function sameBaseURL(left, right) {
  const normalize = (value) => String(value ?? '').trim().toLowerCase().replace(/\/+$/, '')
  const one = normalize(left)
  return one.length > 0 && one === normalize(right)
}

/**
 * Блок переключения домена CheapVibeCode.
 *
 * Одна кнопка на каждый адрес из `providers.endpoints`: подпись — hostname,
 * подсказка — полный URL, текущий домен отмечен `aria-pressed` и выключен.
 * Клик сразу пишет `baseURL` маршрута в профильный патч; кнопки «Сохранить»
 * здесь нет, потому что это аварийный переключатель, а не настройка.
 *
 * @param {object} props
 * @param {(key: string) => string} props.t - перевод по ключу словаря.
 * @param {object | null} props.endpoint - блок `endpoint` из состояния.
 * @param {boolean} props.busy - идёт ли переключение.
 * @param {boolean} props.disabled - запретить клики (идёт другая операция).
 * @param {(baseURL: string) => void} props.onSwitch - переключить домен.
 */
export function EndpointBlock({ t, endpoint, busy, disabled, onSwitch }) {
  const endpoints = Array.isArray(endpoint?.endpoints) ? endpoint.endpoints : []
  const current = typeof endpoint?.currentBaseURL === 'string' ? endpoint.currentBaseURL : ''
  return h('div', {
    className: 'cvc2-group',
    'data-group': 'endpoint',
    'data-cvc': 'endpoint',
    'data-busy': busy === true,
  },
  h('h3', null, t('endpointTitle')),
  h('p', { className: 'cvc2-features-note' }, t('endpointNote')),
  h('div', { className: 'cvc2-line cvc2-muted', 'data-cvc': 'endpoint-current' },
    h('b', null, t('endpointRoute')),
    ' ',
    h('span', { className: 'cvc2-mono' }, current.length > 0 ? current : t('endpointUnknown'))),
  endpoints.length === 0
    ? h('div', { className: 'cvc2-muted', 'data-cvc': 'endpoint-none' }, t('endpointNone'))
    : h('div', { className: 'cvc2-actions cvc2-endpoints', 'data-cvc': 'endpoint-list' },
      endpoints.map((url) => {
        const active = sameBaseURL(url, current)
        return h('button', {
          type: 'button',
          className: 'cvc2-btn cvc2-endpoint',
          key: url,
          title: url,
          'data-cvc': 'endpoint-button',
          'data-endpoint': url,
          'data-active': active,
          'aria-pressed': active,
          disabled: disabled === true || active,
          onClick: () => onSwitch(url),
        },
        hostnameOf(url),
        active ? h('span', { className: 'cvc2-muted' }, ` · ${t('endpointCurrent')}`) : null)
      })))
}

/** Одна строка блока «Последние запросы». */
function requestLine(key, label, value, tone) {
  return h('div', { className: tone === 'error' ? 'cvc2-line cvc2-error' : 'cvc2-line', key },
    h('b', null, label),
    h('span', { className: 'cvc2-mono' }, ` ${value}`))
}

/**
 * Домены последних запросов: каталог, баланс и перехваченные запросы к модели.
 *
 * Все три источника независимы, и любого из них может не быть — тогда строка
 * показывает «нет данных», а не сконфигурированный адрес. Показывать настроенный
 * домен как сработавший нельзя: именно его падение и привело к фолбэку.
 *
 * @param {object} props
 * @param {(key: string) => string} props.t - перевод по ключу словаря.
 * @param {object} props.state - состояние стора.
 */
export function LastRequestsBlock({ t, state }) {
  const source = state !== null && typeof state === 'object' ? state : {}
  const lastRun = source.lastRun !== null && typeof source.lastRun === 'object' ? source.lastRun : null
  const retries = Number.isFinite(source.endpoint?.retries) ? source.endpoint.retries : 0
  const budget = retries + 1
  const lines = []

  // Каталог и модели: домен приходит из отчёта последнего прогона.
  const catalogDomain = typeof lastRun?.endpointDomain === 'string' ? lastRun.endpointDomain : ''
  const catalogAttempts = Number.isInteger(lastRun?.endpointAttempts) ? lastRun.endpointAttempts : 0
  const catalogNote = [
    lastRun?.endpointFallback === true ? t('fallbackLabel') : '',
    catalogAttempts > 1 ? `${t('attemptsLabel')} ${catalogAttempts}/${budget}` : '',
  ].filter(Boolean).join(', ')
  lines.push(requestLine('models', t('lastModels'), catalogDomain.length > 0
    ? `${catalogDomain}${catalogNote.length > 0 ? ` (${catalogNote})` : ''}`
    : t('noData')))

  // Баланс: по строке на провайдера из последнего снятого снапшота.
  const balanceRows = Array.isArray(source.lastBalance?.providers) ? source.lastBalance.providers : []
  if (balanceRows.length === 0) {
    lines.push(requestLine('balance', t('lastBalance'), t('noData')))
  } else {
    balanceRows.forEach((row, index) => {
      const name = row?.displayName || row?.provider || '—'
      const used = typeof row?.usedDomain === 'string' && row.usedDomain.length > 0 ? row.usedDomain : ''
      const value = used.length > 0
        ? `${used}${row?.fallback === true ? ` (${t('fallbackLabel')})` : ''}`
        : row?.balanceError ? String(row.balanceError) : t('noData')
      lines.push(requestLine(
        `balance-${index}`,
        `${t('lastBalance')}: ${name}`,
        value,
        used.length === 0 && row?.balanceError ? 'error' : '',
      ))
    })
  }

  // Перехваченные запросы к модели: последний отчёт экспериментальной обёртки.
  const model = source.lastModelRequest
  if (model === null || model === undefined) {
    lines.push(requestLine('model', t('lastModelRequest'), t('noData')))
  } else {
    const tried = Array.isArray(model.attempts) ? model.attempts.length : 0
    const used = typeof model.usedDomain === 'string' ? model.usedDomain : ''
    const value = model.ok === true
      ? `${used.length > 0 ? used : t('noData')}`
        + `${model.fallback === true ? ` (${t('fallbackLabel')}, ${t('attemptsLabel')} ${tried})` : ''}`
      : `${typeof model.error === 'string' && model.error.length > 0 ? model.error : t('runError')}`
        + `${tried > 0 ? ` (${t('attemptsLabel')} ${tried})` : ''}`
    lines.push(requestLine('model', t('lastModelRequest'), value, model.ok === true ? '' : 'error'))
  }

  return h('div', { className: 'cvc2-status', 'data-cvc': 'last-requests' },
    h('h3', null, t('lastRequests')),
    ...lines)
}

/**
 * Итог последнего прогона.
 *
 * Поля проверяются по одному: ответ мог прийти от прежней версии хоста или
 * быть неполным, и тогда блок не должен падать на `undefined.length`.
 */
export function StatusBlock({ t, value }) {
  if (value === null || value === undefined) return null
  const lines = []
  const added = Array.isArray(value.added) ? value.added : []
  const removed = Array.isArray(value.removed) ? value.removed : []
  const changed = Array.isArray(value.changed) ? value.changed : []
  const warnings = Array.isArray(value.warnings) ? value.warnings : []
  const allowlist = value.allowlist !== null && typeof value.allowlist === 'object' ? value.allowlist : {}
  const allowlistAdded = Array.isArray(allowlist.added) ? allowlist.added : []
  const allowlistPruned = Array.isArray(allowlist.pruned) ? allowlist.pruned : []

  lines.push(h('div', { className: 'cvc2-line', key: 'counts' },
    h('span', null, h('b', null, t('catalogCount')), ` ${value.catalogModels ?? '—'}`),
    h('span', null, h('b', null, t('currentCount')), ` ${value.currentModels ?? '—'}`),
    h('span', null, h('b', null, t('nextCount')), ` ${value.nextModels ?? '—'}`),
    h('span', null, h('b', null, t('levels')), ' ', h('span', { className: 'cvc2-mono' }, value.levelsSource || '—')),
  ))
  const empty = added.length === 0 && removed.length === 0 && changed.length === 0
  lines.push(h('div', { className: empty ? 'cvc2-ok' : '', key: 'diff' },
    empty ? t('noDiff') : [
      added.length ? `${t('added')}: ${joinList(added)}` : '',
      removed.length ? `${t('removed')}: ${joinList(removed)}` : '',
      changed.length
        ? `${t('changed')}: ${changed.map((row) => `${row?.id ?? '?'} (${joinList(row?.fields)})`).join(', ')}`
        : '',
    ].filter(Boolean).join(' · '),
  ))
  if (allowlistAdded.length > 0) {
    lines.push(h('div', { key: 'al-add' }, `${t('allowlistAdded')}: ${joinList(allowlistAdded)}`))
  }
  if (allowlistPruned.length > 0) {
    lines.push(h('div', { key: 'al-prune' }, `${t('allowlistPruned')}: ${joinList(allowlistPruned)}`))
  }
  for (const [index, warning] of warnings.entries()) {
    lines.push(h('div', { className: 'cvc2-warn', key: `warn-${index}` }, String(warning)))
  }
  if (value.error) {
    lines.push(h('div', { className: 'cvc2-error', key: 'error' }, `${t('runError')}: ${value.error}`))
  }
  if (value.at) {
    lines.push(h('div', { className: 'cvc2-muted', key: 'at' }, String(value.at)))
  }
  if (value.applied === true) {
    lines.push(h('div', { className: 'cvc2-ok', key: 'applied' }, '✓'))
  }
  return h('div', { className: 'cvc2-status', 'data-cvc': 'status' }, h('h3', null, t('statusTitle')), ...lines)
}

/** Короткая строка для страницы плагина: там под форму нет места. */
export function BundleSummary({ t }) {
  return h('span', { className: 'cvc2-muted' }, t('summary'))
}

/**
 * Блок «Подключить CheapVibeCode».
 *
 * Виден, пока CVC-маршрут не найден по baseURL или у его ключа нет значения.
 * Один вызов `POST /cvc/onboard` проверяет ключ, создаёт или обновляет маршрут,
 * пишет модели и выбирает модель по умолчанию. После успеха блок сворачивается
 * в строку «подключено». Ключ остаётся только в поле пароля и уходит на хост;
 * в разметке ответа и в патче его нет.
 */
export function OnboardingBlock({ t, onboarding, config, busy, disabled, onOnboard }) {
  const [apiKey, setApiKey] = React.useState('')
  const [provider, setProvider] = React.useState('cheapvibecode')
  const [baseURL, setBaseURL] = React.useState(() => (typeof config?.providers?.baseURL === 'string' ? config.providers.baseURL : ''))
  const [defaultModel, setDefaultModel] = React.useState('')
  const [setDefault, setSetDefault] = React.useState(true)
  const [error, setError] = React.useState('')
  const [done, setDone] = React.useState(null)

  const submit = React.useCallback(async () => {
    setError('')
    setDone(null)
    const input = { apiKey: apiKey.trim(), setDefault }
    if (onboarding?.routeConfigured !== true) {
      input.provider = provider.trim()
      input.baseURL = baseURL
    }
    if (defaultModel.trim().length > 0) input.defaultModel = defaultModel.trim()
    try {
      const result = await onOnboard(input)
      setApiKey('')
      setDone(result)
    } catch (failure) {
      setError(messageOf(failure))
    }
  }, [apiKey, provider, baseURL, defaultModel, setDefault, onboarding, onOnboard])

  if (onboarding === null || onboarding === undefined) return null
  const connected = onboarding.routeConfigured === true && onboarding.keyConfigured === true
  if (connected) {
    return h('div', {
      className: 'cvc2-group',
      'data-group': 'onboarding',
      'data-cvc': 'onboarding',
      'data-state': 'connected',
      key: 'onboarding',
    },
    h('h3', null, t('onboardingTitle')),
    h('p', { className: 'cvc2-ok', 'data-cvc': 'onboarding-status' },
      `${t('onboardingConnected')}: ${onboarding.provider} → ${onboarding.baseURL}`),
    )
  }

  const keyReady = onboarding.keyConfigured === true
  const endpoints = Array.isArray(config?.providers?.endpoints) ? config.providers.endpoints : []
  const options = endpoints.length > 0 ? endpoints : [baseURL]
  return h('div', {
    className: 'cvc2-group',
    'data-group': 'onboarding',
    'data-cvc': 'onboarding',
    'data-state': 'setup',
    key: 'onboarding',
  },
  h('h3', null, t('onboardingTitle')),
  h('p', { className: 'cvc2-features-note' }, t('onboardingNote')),
  onboarding.hint && !onboarding.routeConfigured
    ? h('p', { className: 'cvc2-warn', 'data-cvc': 'onboarding-hint' }, `${t('onboardingHint')}: ${onboarding.hint}`)
    : null,
  h(Field, {
    label: t('onboardingKey'),
    hint: keyReady
      ? `${t('onboardingKeyKeep')} (${onboarding.apiKeyRef}${onboarding.keySource ? `, ${onboarding.keySource}` : ''})`
      : `${t('onboardingKeyHint')} (${onboarding.apiKeyRef})`,
  }, h('input', {
    type: 'password',
    value: apiKey,
    placeholder: 'sk-…',
    spellCheck: false,
    autoComplete: 'off',
    'data-cvc': 'onboarding-key',
    onChange: (event) => setApiKey(event.target.value),
  })),
  onboarding.routeConfigured !== true
    ? [
      h(Field, { label: t('onboardingProvider'), hint: t('onboardingProviderHint'), key: 'provider' },
        h(TextInput, { value: provider, onChange: setProvider })),
      h(Field, { label: t('onboardingBaseUrl'), hint: t('onboardingBaseUrlHint'), key: 'baseurl' },
        h('select', {
          value: baseURL,
          'data-cvc': 'onboarding-baseurl',
          onChange: (event) => setBaseURL(event.target.value),
        }, options.map((url) => h('option', { value: url, key: url }, url)))),
    ]
    : null,
  h(Field, { label: t('onboardingDefaultModel'), hint: t('onboardingDefaultModelHint') },
    h(TextInput, { value: defaultModel, onChange: setDefaultModel, placeholder: 'gpt-5.6-terra' })),
  h(Field, { label: t('onboardingSetDefault'), hint: t('onboardingSetDefaultHint') },
    h(Switch, { checked: setDefault, label: t('onboardingSetDefault'), onChange: setSetDefault })),
  h('div', { className: 'cvc2-actions' },
    h('button', {
      type: 'button',
      className: 'cvc2-btn',
      'data-primary': true,
      'data-action': 'onboard',
      disabled: disabled || (apiKey.trim().length === 0 && !keyReady),
      onClick: submit,
    }, busy ? t('onboardingConnecting') : t('onboardingConnect')),
    h('span', {
      className: 'cvc2-note',
      'data-kind': error.length > 0 ? 'error' : '',
      'data-cvc': 'onboarding-note',
    }, error.length > 0 ? `${t('onboardingError')}: ${error}` : ''),
  ),
  done !== null
    ? h('p', { className: 'cvc2-ok', 'data-cvc': 'onboarding-result' }, `${t('onboardingDone')}: ${done.provider} · ${done.models}`)
    : null,
  )
}

/** Значок секции в навигации настроек: каталог, коэффициент и баланс вместе. */
export function NavIcon({ size = 16 }) {
  return h('svg', {
    width: size,
    height: size,
    viewBox: '0 0 64 64',
    'aria-hidden': true,
    style: { display: 'block' },
  },
  h('path', { d: 'M14 16h22a8 8 0 0 1 8 8v4', fill: 'none', stroke: 'currentColor', strokeWidth: 5, strokeLinecap: 'round' }),
  h('path', { d: 'M46 24h4v26H22', fill: 'none', stroke: 'currentColor', strokeWidth: 5, strokeLinecap: 'round', strokeLinejoin: 'round' }),
  h('path', { d: 'M14 16v32h14', fill: 'none', stroke: 'currentColor', strokeWidth: 5, strokeLinecap: 'round', strokeLinejoin: 'round' }),
  h('path', { d: 'M36 40h6', fill: 'none', stroke: 'currentColor', strokeWidth: 5, strokeLinecap: 'round' }),
  h('path', { d: 'M26 34h8', fill: 'none', stroke: 'currentColor', strokeWidth: 5, strokeLinecap: 'round' }),
  )
}

/** Контрол поля по его виду. */
function Control({ field, draft, t, setValue }) {
  const value = draft.values[field.id]
  if (field.kind === 'switch') {
    return h(Switch, {
      checked: value === true,
      label: t(field.labelKey),
      onChange: (next) => setValue(field.id, next),
    })
  }
  if (field.kind === 'number') {
    return h(NumberInput, {
      value,
      min: field.min,
      max: field.max,
      step: field.step,
      onChange: (next) => setValue(field.id, next),
    })
  }
  if (field.kind === 'list') {
    return h(ListInput, { value, onChange: (next) => setValue(field.id, next) })
  }
  return h(TextInput, { value, onChange: (next) => setValue(field.id, next) })
}

/** Человеческое описание ошибок проверки. */
function describeErrors(t, errors) {
  return errors.map((error) => {
    const field = FIELD_LIST.find((item) => item.id === error.field)
    const label = field === undefined ? error.field : t(field.labelKey)
    return `${label}: ${t(error.code)}`
  }).join('; ')
}

/**
 * Страница настроек.
 *
 * @param {object} props
 * @param {(key: string) => string} props.t - перевод по ключу словаря.
 * @param {object} props.store - стор клиентской половины.
 * @param {boolean} [props.embedded] - блок на странице плагина, без описания.
 */
export function SettingsPage({ t, store, embedded = false }) {
  const [snapshot, setSnapshot] = React.useState(() => store.getState())
  const [draft, setDraft] = React.useState(() => createDraft(snapshot.config, snapshot.features))
  const [busy, setBusy] = React.useState('')
  const [note, setNote] = React.useState(null)
  const [run, setRun] = React.useState(null)
  const [confirming, setConfirming] = React.useState(false)

  // Стор обновляется извне (первая загрузка, сохранение, чужой refresh).
  // Черновик не перезаписывается, пока в нём есть несохранённые правки.
  React.useEffect(() => {
    const off = store.subscribe((next) => setSnapshot(next))
    return () => off()
  }, [store])

  React.useEffect(() => {
    if (isDirty(draft, snapshot.config, snapshot.features)) return
    setDraft(createDraft(snapshot.config, snapshot.features))
  }, [snapshot.config, snapshot.features])

  const setValue = React.useCallback((fieldId, value) => {
    setDraft((current) => withField(current, fieldId, value))
  }, [])

  const dirty = isDirty(draft, snapshot.config, snapshot.features)
  const disabled = busy !== ''

  const onSave = React.useCallback(async () => {
    const errors = validateDraft(draft)
    if (errors.length > 0) {
      setNote({ kind: 'error', text: `${t('errFields')}: ${describeErrors(t, errors)}` })
      return
    }
    setBusy('save')
    setNote(null)
    try {
      await store.save(draftToConfig(draft, snapshot.config))
      const next = store.getState()
      setSnapshot(next)
      setDraft(createDraft(next.config, next.features))
      setNote({ kind: 'ok', text: t('saved') })
    } catch (error) {
      setNote({ kind: 'error', text: `${t('errSave')}: ${messageOf(error)}` })
    } finally {
      setBusy('')
    }
  }, [draft, snapshot.config, store, t])

  const onRun = React.useCallback(async (action) => {
    setBusy(action)
    setNote(null)
    setConfirming(false)
    try {
      const value = await store.run(action)
      setRun(value)
      setSnapshot(store.getState())
      if (value?.ok === true) {
        setNote({ kind: 'ok', text: action === 'apply' ? t('applied') : t('checked') })
      } else {
        setNote({ kind: 'error', text: `${t('runError')}: ${value?.error ?? ''}` })
      }
    } catch (error) {
      setNote({ kind: 'error', text: `${t('errRun')}: ${messageOf(error)}` })
    } finally {
      setBusy('')
    }
  }, [store, t])

  const onReset = React.useCallback(() => {
    setDraft(defaultsDraft())
    setNote({ kind: 'warn', text: t('resetDone') })
  }, [t])

  // Переключение домена пишет профильный патч сразу, минуя черновик формы:
  // это аварийное действие, и оно не должно зависеть от несохранённых правок.
  const onEndpoint = React.useCallback(async (baseURL) => {
    setBusy('endpoint')
    setNote(null)
    try {
      await store.setEndpoint(baseURL)
      const next = store.getState()
      setSnapshot(next)
      setNote({ kind: 'ok', text: `${t('endpointSwitched')} ${hostnameOf(baseURL)}` })
    } catch (error) {
      setNote({ kind: 'error', text: `${t('errEndpoint')}: ${messageOf(error)}` })
    } finally {
      setBusy('')
    }
  }, [store, t])

  // Онбординг пишет патч сразу (как и переключатель домена): это настройка
  // подключения, а не черновик формы, и зависит только от введённого ключа.
  const onOnboard = React.useCallback(async (input) => {
    setBusy('onboard')
    setNote(null)
    try {
      const result = await store.onboard(input)
      setSnapshot(store.getState())
      setNote({ kind: 'ok', text: t('onboardingDone') })
      return result
    } catch (error) {
      setNote({ kind: 'error', text: `${t('onboardingError')}: ${messageOf(error)}` })
      throw error
    } finally {
      setBusy('')
    }
  }, [store, t])

  if (snapshot.config === null) {
    return h('div', { className: 'cvc2-page', 'data-cvc': 'page' },
      h(embedded ? 'h3' : 'h2', { className: embedded ? 'cvc2-embedded-title' : undefined }, t('title')),
      h('p', { className: 'cvc2-desc' }, note?.text ?? (snapshot.error ? `${t('errLoad')}: ${snapshot.error}` : t('loading'))),
    )
  }

  const status = run ?? snapshot.lastRun ?? snapshot.status
  const groups = GROUPS.map((group) => {
    const fields = fieldsOfGroup(group.id)
    if (fields.length === 0) return null
    return h('div', { className: 'cvc2-group', 'data-group': group.id, key: group.id },
      h('h3', null, t(group.titleKey)),
      fields.map((field) => h(Field, {
        label: t(field.labelKey),
        hint: t(field.hintKey),
        key: field.id,
      }, h('div', { 'data-field': field.id },
        h(Control, { field, draft, t, setValue })))),
    )
  })

  return h('div', { className: 'cvc2-page', 'data-cvc': 'page' },
    h(embedded ? 'h3' : 'h2', { className: embedded ? 'cvc2-embedded-title' : undefined }, t('title')),
    embedded ? null : h('p', { className: 'cvc2-desc' }, t('desc')),

    h(OnboardingBlock, {
      t,
      onboarding: snapshot.onboarding,
      config: snapshot.config,
      busy: busy === 'onboard',
      disabled,
      onOnboard,
      key: 'onboarding',
    }),

    h('div', { className: 'cvc2-group', 'data-group': 'features', key: 'features' },
      h('h3', null, t('groupFeatures')),
      h('p', { className: 'cvc2-features-note' }, t('featuresNote')),
      FEATURE_ITEMS.map((item) => h(Field, {
        label: t(item.labelKey),
        hint: t(item.hintKey),
        key: item.key,
      }, h('div', { 'data-field': `feature.${item.key}` },
        h(Switch, {
          checked: draft.features[item.key] === true,
          feature: item.key,
          label: t(item.labelKey),
          onChange: (next) => setDraft((current) => withFeature(current, item.key, next)),
        })))),
    ),

    h(EndpointBlock, {
      t,
      endpoint: snapshot.endpoint,
      busy: busy === 'endpoint',
      disabled,
      onSwitch: onEndpoint,
      key: 'endpoint',
    }),

    ...groups,

    h(StatusBlock, { t, value: status, key: 'status' }),

    h(LastRequestsBlock, { t, state: snapshot, key: 'last-requests' }),

    h('div', { className: 'cvc2-actions', 'data-cvc': 'actions', key: 'actions' },
      h('button', {
        type: 'button',
        className: 'cvc2-btn',
        'data-primary': true,
        'data-action': 'save',
        disabled: disabled || !dirty,
        onClick: onSave,
      }, busy === 'save' ? t('saving') : t('save')),
      h('button', {
        type: 'button',
        className: 'cvc2-btn',
        'data-action': 'check',
        disabled,
        onClick: () => onRun('plan'),
      }, busy === 'plan' ? t('checking') : t('check')),
      h('button', {
        type: 'button',
        className: 'cvc2-btn',
        'data-action': 'apply',
        disabled,
        onClick: () => setConfirming(true),
      }, busy === 'apply' ? t('applying') : t('apply')),
      h('button', {
        type: 'button',
        className: 'cvc2-btn',
        'data-action': 'reset',
        disabled,
        onClick: onReset,
      }, t('reset')),
      h('span', { className: 'cvc2-note', 'data-kind': note?.kind ?? '', 'data-cvc': 'note' }, note?.text ?? ''),
    ),

    confirming ? h('div', { className: 'cvc2-status', key: 'confirm' },
      h('div', null, t('confirmApply')),
      h('div', { className: 'cvc2-actions', style: { marginTop: '8px' } },
        h('button', { type: 'button', className: 'cvc2-btn', 'data-primary': true, onClick: () => onRun('apply') }, t('confirmYes')),
        h('button', { type: 'button', className: 'cvc2-btn', onClick: () => setConfirming(false) }, t('confirmNo')),
      ),
    ) : null,

    h('p', { className: 'cvc2-hint', key: 'dirty' },
      [
        t('checkUsesSaved'),
        dirty ? `${t('dirty')}` : '',
        snapshot.configShape === 'legacy' ? t('legacyHint') : '',
      ].filter(Boolean).join(' · ')),
    h('p', { className: 'cvc2-hint cvc2-mono', key: 'patch', 'data-cvc': 'patch' },
      `${t('patch')}: ${snapshot.patchPath || '—'}`),
  )
}
