# Changelog

All notable changes to this plugin are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

The package name, the composition row id (`cvc-catalog-sync`) and the locale
namespace stay the same across the major versions, because a profile refers to
them by name. Everything else about the configuration surface is versioned: the
row config moved from a flat list of keys to groups, and the HTTP routes moved
under one prefix.

## [Unreleased]

## [3.0.1] - 2027-01-02

### English

- **Refreshed README screenshots.** Retaken on DSH 0.4.0-rc.2 with plugin 3.0.0:
  the settings page shows three function switches and no domain block, the model
  picker shows the coefficient badges for the current CheapVibeCode models, and
  the balance panel shows the card without the removed domain and attempt lines.
  The EN and RU overview cards were recomposed; the outdated 2.1.0 frames and the
  note about screenshots predating 3.0.0 are gone. No code changes.

### Русский

- **Обновлены скриншоты в README.** Пересняты на DSH 0.4.0-rc.2 с плагином 3.0.0:
  на странице настроек три переключателя функций и нет блока доменов, в выборе
  модели видны бейджи коэффициентов текущих моделей CheapVibeCode, на панели
  баланса карточка без удалённых строк о домене и попытках. Обложки EN и RU
  пересобраны; устаревшие кадры 2.1.0 и примечание о скриншотах до 3.0.0
  убраны. Изменений кода нет.

## [3.0.0] - 2027-01-01

### English

- **Removed automatic domain fallback and the experimental model-request
  interception.** `lib/fallback.js` and `lib/model-fallback.js` are gone; the
  plugin never switches domains and never wraps `globalThis.fetch`. It talks only
  to the route's `baseURL` and to `catalog.installerUrls` for reasoning levels.
- **Kept `providers.retries` as same-address retries.** The new `lib/retry.js`
  (`withRetries`) repeats only `network`, `timeout` and HTTP 502/503/504/520–530
  on the same fixed `baseURL`, up to `1 + retries` attempts, and rethrows any
  other failure at once. No other domain is ever tried, cached or written into the
  route.
- **Removed the 2.1.0 domain surface.** Deleted `features.domainFallback`,
  `providers.endpoints` and `providers.modelFallback` from the schema and
  defaults (old keys in a profile patch are ignored and dropped on the next save),
  deleted `POST /cvc/endpoint`, the **CheapVibeCode domain** switcher and the
  **Last requests** block, and removed `endpoint`, `lastBalance` and
  `lastModelRequest` from `/cvc/state` and `PUT /cvc/config`. `POST /cvc/onboard`
  no longer returns `usedBaseURL`.
- **Removed the endpoint fields from the tools.** `cvc_catalog` no longer has
  `endpointDomain`, `endpointAttempts` and `endpointFallback`; `cvc_balance` no
  longer has `usedDomain`, `fallback` and `attempts`; their descriptions and
  schemas no longer promise domain failover.
- **Installer levels are read strictly from `catalog.installerUrls`.** They are
  not mirrored onto other domains; `providers.retries` applies to the configured
  addresses as is.
- **Onboarding domain list is fixed.** The **Connect CheapVibeCode** block offers
  the two main CVC domains (`https://ru.cheapvibecode.ru/v1` and
  `https://cheapvibecode.ru/v1`) as the starting `baseURL`, independent of the
  removed `providers.endpoints`.
- **Choosing the best CheapVibeCode domain is left to the official CheapCode
  Helper** (`https://ru.cheapvibecode.ru/docs#helper`,
  `https://github.com/itsmepicus/cheapcode-helper`), which routes the domains at
  the system level without changing Harness settings.
- **Tests and docs.** Removed the fallback/model-fallback suites; added
  `test/retry.test.mjs` and regression checks that `globalThis.fetch` is never
  replaced, that requests stay on one `baseURL`, that `POST /cvc/endpoint`
  answers `404` and that old config keys are ignored. README EN/RU, ARCHITECTURE,
  COMPATIBILITY, DETAIL, UPGRADING, SECURITY and locale metadata are updated;
  `docs/screenshots/fallback.png` is removed (the settings/overview screenshots
  predate 3.0.0 and still show the removed domain controls).

### Русский

- **Удалены автоматический фолбэк доменов и экспериментальный перехват
  запросов к модели.** Файлы `lib/fallback.js` и `lib/model-fallback.js` удалены;
  плагин не переключает домены и не подменяет `globalThis.fetch`. Он обращается
  только к `baseURL` маршрута и к `catalog.installerUrls` для уровней мышления.
- **`providers.retries` оставлен как повторы на том же адресе.** Новый
  `lib/retry.js` (`withRetries`) повторяет только `network`, `timeout` и HTTP
  502/503/504/520–530 на одном фиксированном `baseURL`, до `1 + retries` попыток,
  а любую другую ошибку пробрасывает сразу. Другой домен никогда не пробуется,
  не кэшируется и не пишется в маршрут.
- **Удалена доменная обвязка 2.1.0.** Из схемы и умолчаний убраны
  `features.domainFallback`, `providers.endpoints` и `providers.modelFallback`
  (старые ключи в патче игнорируются и убираются при следующем сохранении),
  удалены `POST /cvc/endpoint`, переключатель **Домен CheapVibeCode** и блок
  **Последние запросы**, из `/cvc/state` и `PUT /cvc/config` убраны `endpoint`,
  `lastBalance` и `lastModelRequest`. `POST /cvc/onboard` больше не возвращает
  `usedBaseURL`.
- **Из инструментов убраны поля эндпоинта.** У `cvc_catalog` больше нет
  `endpointDomain`, `endpointAttempts` и `endpointFallback`; у `cvc_balance` —
  `usedDomain`, `fallback` и `attempts`; их описания и схемы больше не обещают
  фолбэк по доменам.
- **Уровни установщика читаются строго из `catalog.installerUrls`.** На другие
  домены они не зеркалятся; `providers.retries` применяется к заданным адресам
  как есть.
- **Список доменов онбординга фиксированный.** Блок **Подключить CheapVibeCode**
  предлагает два основных домена CVC (`https://ru.cheapvibecode.ru/v1` и
  `https://cheapvibecode.ru/v1`) как стартовый `baseURL`, без удалённых
  `providers.endpoints`.
- **Выбор лучшего домена CheapVibeCode оставлен официальному CheapCode Helper**
  (`https://ru.cheapvibecode.ru/docs#helper`,
  `https://github.com/itsmepicus/cheapcode-helper`), который ведёт домены на
  уровне системы, не меняя настройки Harness.
- **Тесты и документация.** Наборы fallback/model-fallback удалены; добавлены
  `test/retry.test.mjs` и регрессионные проверки, что `globalThis.fetch` не
  подменяется, запросы остаются на одном `baseURL`, `POST /cvc/endpoint`
  отвечает `404`, а старые ключи конфига игнорируются. Обновлены README EN/RU,
  ARCHITECTURE, COMPATIBILITY, DETAIL, UPGRADING, SECURITY и метаданные локалей;
  `docs/screenshots/fallback.png` удалён (скриншоты настроек и обзора сняты до
  3.0.0 и ещё показывают удалённые элементы управления доменами).

## [2.2.1] - 2026-12-27

### English

- **The DSH 0.4 compatibility range is now in the field DSH reads.** The range
  moved from `dsh.engines.dsh` to the top-level `engines.dsh` beside
  `engines.node`; DSH 0.2–0.4 reads the top-level field and ignores the nested
  one, so the old range was never enforced. The range is widened to
  `>=0.2.2-rc.3 <0.5.0-0`. Checked with the real
  `evaluatePluginCompatibility` from DSH 0.4.0-rc.1: `0.4.0-rc.1` and `0.4.0`
  are compatible, `0.5.0` and its prereleases are refused with `engines.dsh`.
- **Checked on DSH 0.4.0-rc.1.** Reviewed the upgrade guides from
  `0.3.0-rc.2` through `0.4.0-alpha.3` and the installed sources: the Host
  tools, the `/cvc` routes (`auth: 'required'` and `PeerScope`),
  `configEditor`, `credentials`, the four Client slots,
  `data-model-id`/`data-provider-id` and the used `--dsw-alias-*` theme tokens
  are unchanged. `llm-pi-ai` still accepts the model fields the plugin writes
  and the same reasoning levels. A standalone smoke against the installed
  `WebServer` passed the HTTP auth contract with zero repeated `admit()` calls.
  No Host or Client code changes were needed.
- **Compaction note.** DSH 0.4 no longer deducts the request output cap from
  the `compaction-basic` pressure trigger. The quarter-of-window `maxTokens`
  cap is kept for the supported 0.2.x–0.3.x lines and as a conservative output
  cap; on 0.4 it is not required to avoid `MODEL_SWITCH_COMPACTION_FAILED`.
  The `buildModels` warning now names "DSH 0.2.2–0.3.0-rc.3".

### Русский

- **Диапазон совместимости с DSH теперь в том поле, которое читает DSH.**
  Диапазон перенесён из `dsh.engines.dsh` в верхнеуровневый `engines.dsh`
  рядом с `engines.node`: DSH 0.2–0.4 читает верхнеуровневое поле и игнорирует
  вложенное, поэтому старый диапазон не проверялся. Диапазон расширен до
  `>=0.2.2-rc.3 <0.5.0-0`. Проверено настоящей `evaluatePluginCompatibility` из
  DSH 0.4.0-rc.1: `0.4.0-rc.1` и `0.4.0` совместимы, `0.5.0` и его prerelease
  отклоняются с `engines.dsh`.
- **Проверено на DSH 0.4.0-rc.1.** Просмотрены upgrade-guide с `0.3.0-rc.2` по
  `0.4.0-alpha.3` и исходники установленной версии: Host-инструменты, маршруты
  `/cvc` (`auth: 'required'` и `PeerScope`), `configEditor`, `credentials`,
  четыре клиентских слота, `data-model-id`/`data-provider-id` и используемые
  токены темы `--dsw-alias-*` не изменились. `llm-pi-ai` по-прежнему принимает
  поля моделей, которые пишет плагин, и те же уровни мышления. Standalone smoke
  на установленном `WebServer` прошёл контракт HTTP-авторизации без повторных
  вызовов `admit()`. Правок кода хоста и клиента не потребовалось.
- **Про сжатие.** DSH 0.4 больше не вычитает лимит вывода запроса из порога
  давления `compaction-basic`. Ограничение `maxTokens` четвертью окна
  оставлено для поддерживаемых линий 0.2.x–0.3.x и как консервативный лимит
  вывода; на 0.4 оно не нужно для обхода `MODEL_SWITCH_COMPACTION_FAILED`.
  Предупреждение `buildModels` теперь называет «DSH 0.2.2–0.3.0-rc.3».

## [2.2.0] - 2026-12-20

### English

- **A renamed CVC provider keeps syncing.** `catalog.provider` is no longer the
  primary key: the route is found by the host of its `baseURL` against
  `providers.match`. If the provider was renamed, the hint is stale or the field
  is empty and exactly one CVC route exists, that route is used. An explicit hint
  that names an existing CVC route still wins; a hint that names an existing
  non-CVC route, no CVC route at all, or several CVC routes without a hint answer
  `409` (the ambiguous message lists the candidates). The same resolution is
  used by catalog sync, the endpoint switch, coefficients and the model-request
  wrapper. `catalog.provider` now defaults to `''`; old explicit values keep
  working as hints. A provider row with a custom id is also found by the
  `@deepseek-ai/dsh-llm-pi-ai` package name.
- **Onboarding: Connect CheapVibeCode.** A new block at the top of
  **Settings → CVC** asks for the API key (a password field) and, in one click,
  checks it with `GET {baseURL}/models`, builds the model list with the catalog
  sync rules and the installer's reasoning levels, writes the provider profile
  into `llm-pi-ai` (`displayName`, `apiKeyEnv`, `api: openai-completions`,
  `baseURL`, `compat`, `models`), stores the key through
  `ctx.credentials.set()` — never in the patch — selects the default model
  (`agent-default-model` via `ctx.agentDefaultModel.saveSelection()`) and syncs
  the subagent `allowedModels`. An existing CVC route is reused with its custom
  fields intact (only `models` are refreshed); a profile without an `llm-pi-ai`
  row gets the row inserted. The key is never returned or logged.
- **`POST /cvc/onboard`** with `{apiKey?, provider?, baseURL?, defaultModel?,
  reasoningEffort?, setDefault?}` does the same over HTTP; `GET /cvc/state`,
  `PUT /cvc/config` and `POST /cvc/endpoint` add an `onboarding` block
  (`routeConfigured`, `provider`, `baseURL`, `apiKeyRef`, `keyConfigured`,
  `keySource`, `keyWritable`, `candidates`, `hint`) that the page uses to show
  the form or the connected status. The block never contains the key value.
- **Model wrapper no longer guesses a domain.** When the CVC route is ambiguous
  or the hint names a non-CVC route, the experimental model-request wrapper gets
  no candidates and passes requests through untouched instead of picking the
  first CVC route. The coefficients read may still use another CVC route: it is
  a read-only `GET /models` and never a catalog write target.

### Русский

- **Переименованный провайдер CVC продолжает синхронизироваться.**
  `catalog.provider` больше не основной ключ: маршрут ищется по хосту `baseURL`
  среди `providers.match`. Если провайдер переименовали, подсказка устарела или
  поле пустое, а CVC-маршрут ровно один — используется он. Явная подсказка на
  существующий CVC-маршрут по-прежнему главнее; подсказка на существующий
  не-CVC маршрут, отсутствие CVC-маршрутов или несколько маршрутов без
  подсказки дают `409` (в неоднозначности перечислены кандидаты). Это же
  разрешение используют синхронизация каталога, переключатель домена,
  коэффициенты и обёртка запросов к модели. Умолчание `catalog.provider` теперь
  `''`; старые явные значения работают как подсказки. Строка провайдеров с
  другим id тоже находится по имени пакета `@deepseek-ai/dsh-llm-pi-ai`.
- **Онбординг: «Подключить CheapVibeCode».** Новый блок вверху
  **Настройки → CVC** просит API-ключ (поле `password`) и одним нажатием
  проверяет его через `GET {baseURL}/models`, собирает модели по правилам
  синхронизации каталога и уровням установщика, пишет профиль провайдера в
  `llm-pi-ai` (`displayName`, `apiKeyEnv`, `api: openai-completions`, `baseURL`,
  `compat`, `models`), сохраняет ключ через `ctx.credentials.set()` — не в патч —
  выбирает модель по умолчанию (`agent-default-model` через
  `ctx.agentDefaultModel.saveSelection()`) и синхронизирует `allowedModels`
  сабагентов. Существующий CVC-маршрут переиспользуется с сохранением его полей
  (обновляются только `models`); профиль без строки `llm-pi-ai` получает её
  вставкой. Ключ не возвращается и не логируется.
- **`POST /cvc/onboard`** с `{apiKey?, provider?, baseURL?, defaultModel?,
  reasoningEffort?, setDefault?}` делает то же по HTTP; `GET /cvc/state`,
  `PUT /cvc/config` и `POST /cvc/endpoint` добавляют блок `onboarding`
  (`routeConfigured`, `provider`, `baseURL`, `apiKeyRef`, `keyConfigured`,
  `keySource`, `keyWritable`, `candidates`, `hint`), по которому страница
  показывает форму или статус подключения. Значения ключа в блоке нет.
- **Обёртка модели больше не угадывает домен.** Если CVC-маршрут неоднозначен
  или подсказка указывает на не-CVC маршрут, экспериментальная обёртка запросов
  к модели не получает кандидатов и пропускает запросы как есть, а не выбирает
  первый CVC-маршрут. Чтение коэффициентов может взять другой CVC-маршрут: это
  только `GET /models` ради цен, не цель записи каталога.

## [2.1.0] - 2026-12-16

### English

- **Domain failover for every plugin request.** CheapVibeCode serves two main
  domains, `ru.cheapvibecode.ru` and `cheapvibecode.ru`, and either can fail on
  its own: on 2026-12-16 the `ru` host was down at Cloudflare and every catalog,
  coefficient and balance request died with
  `Connect Timeout Error (attempted address: ru.cheapvibecode.ru:443)
  (UND_ERR_CONNECT_TIMEOUT)`. The plugin now walks an ordered candidate list —
  the route `baseURL` from the profile patch first, then `providers.endpoints` —
  and repeats only network and temporary failures (`network`, `timeout`, HTTP
  502/503/504/520–530). Cancellations, 401/403, other 4xx, malformed JSON and
  configuration errors are rethrown immediately. The budget is `1 + retries`
  attempts and an external `AbortSignal` stops the walk at once. The stored
  `baseURL` of the route is never rewritten by a fallback; the substitution lives
  inside a single request.
- **Automatic domain fallback is a switch.** `features.domainFallback` (boolean,
  default `true`) is the fourth switch in the Features group. When it is off,
  `providers.endpoints` is ignored: catalog, coefficient and balance requests and
  installer-level maps use only the route's current `baseURL`, and the
  experimental model wrapper is not installed even when `providers.modelFallback`
  is true. `providers.retries` still repeats that same address, and the manual
  endpoint buttons keep working. Turning the switch off or back on takes effect
  without a restart; reports keep `fallback: false` because the domain never
  changes.
- **New settings:** `providers.endpoints` (string list, default
  `["https://ru.cheapvibecode.ru/v1", "https://cheapvibecode.ru/v1"]`),
  `providers.retries` (integer 0–10, default 5, meaning additional attempts) and
  `providers.modelFallback` (boolean, default `true`). All three are `.volatile()`,
  so editing them does not restart the plugin. The misleading `providers.baseURL`
  field is gone from the settings form — the real endpoint has always come from
  the route in `llm-pi-ai`, not from the plugin config. The key stays readable
  and writable for compatibility.
- **One-click endpoint switch.** `POST /cvc/endpoint` with `{ baseURL }` writes
  that address into `providers[catalog.provider].baseURL` of the `llm-pi-ai` row
  through `configEditor.edit()`, keeping every other field, every other route and
  the file comments. The address must be present in `providers.endpoints`,
  otherwise `400`; a missing or ambiguous row or route gives `409`. The catalog
  cache is dropped, so the next request goes to the new domain. The settings page
  renders one button per endpoint (hostname as the label, full URL as the
  tooltip), marks the current one and switches without pressing Save.
- **The domain that actually answered is now visible.** The balance rows carry
  `usedDomain`, `usedBaseURL`, `fallback`, `attempts` and `attemptDomains`; the
  catalog run result carries `endpointDomain`, `endpointAttempts` and
  `endpointFallback`; `GET /cvc/state` adds `endpoint`, `lastBalance` and
  `lastModelRequest`. The balance panel and the settings page show which domain
  answered and which ones were tried — never the configured address as if it had
  worked. Opening the page does not spend a balance request: `lastBalance` is the
  reading the panel already took.
- **Installer URLs survive a dead domain too.** Each path in
  `catalog.installerUrls` is mirrored onto every candidate origin, so the
  reasoning-level map is still fetched when the `ru` host is down. The walk is
  domain-major and starts with the domain the route currently uses, so after a
  manual endpoint switch the live domain is tried first rather than the `ru` one
  that `installerUrls` happens to list. `levelsSource` reports the URL that
  actually answered.
- **The catalog tool no longer aborts before the failover finishes.**
  `cvc_catalog` had a 90 s timeout, while the failover budget alone is up to
  `(1 + retries) × timeoutMs` = 120 s for the catalog plus 180 s for the level
  map with the defaults. DSH cut the run off and the agent got a cancellation
  instead of a result. The timeout is now `TOOL_TIMEOUT_MS` (600 s), which covers
  the worst case and leaves room for the patch write.
- **Both write routes answer with fresh state.** `PUT /cvc/config` now also
  returns `configShape`, `endpoint`, `lastBalance` and `lastModelRequest`, so
  saving a changed `providers.endpoints` updates the switcher buttons without a
  page reload. The client store keeps `configShape` from the previous state when
  an answer does not carry it: switching the domain does not touch the plugin
  row, and dropping the 1.x migration hint would have been a lie. Reading the
  balance from the panel now also fills `state.lastBalance`, so the **Last
  requests** block shows the answering domain right after a manual refresh.
- **Experimental: model-request interception** (`providers.modelFallback`). The
  plugin wraps `globalThis.fetch`, because `dsh-llm-pi-ai` builds its OpenAI
  client with `fetch: undefined` and the SDK therefore takes the global one. The
  wrapper only touches inference requests to CVC hosts — the path must end with
  `/chat/completions`, `/responses` or `/messages` — and only retries
  connection-phase failures (`UND_ERR_CONNECT_TIMEOUT`, `ECONNREFUSED`,
  `ENOTFOUND`, `EAI_AGAIN`, `ENETUNREACH`, `EHOSTUNREACH`, `ETIMEDOUT`, searched
  along the `cause` chain), moving the request onto the next candidate's base:
  the matched `origin` plus base path is replaced wholesale, so an endpoint such
  as `https://host/custom/v1` keeps its prefix, and only the origin is swapped
  when no base matches. HTTP responses, mid-stream errors and aborted signals are
  passed through untouched, bodies that cannot be replayed (`ReadableStream`,
  async iterables) are sent once, and the wrapper is removed when the flag is
  turned off or the plugin stops. `fallback` in the report is only true when the
  domain actually changed. Every install captures its own neighbour in the chain,
  so a wrapper another plugin kept a reference to stays a transparent
  pass-through after our removal instead of recursing into itself. It does not
  replace the built-in DSH retry.
- **README artwork and plugin icon.** Replaced the synthetic `docs/preview.svg`
  with screenshots of the running DSH 0.3.0-rc.2 UI: the localized
  `docs/screenshots/overview.en.png` / `overview.ru.png` and full-size crops of
  the settings page, model picker, balance panel and fallback state. The
  640×300 banner `icon.svg` is replaced by the square CheapVibeCode logo mark
  from cheapvibecode.ru (36×36 viewBox), readable at plugin-row size.
  `docs/DETAIL.md` now uses the real overview.

### Русский

- **Обход доменов для всех запросов плагина.** У CheapVibeCode два основных
  домена — `ru.cheapvibecode.ru` и `cheapvibecode.ru`, и любой из них может лечь
  независимо: 2026-12-16 `ru`-хост не отвечал на стороне Cloudflare, и каждый
  запрос каталога, коэффициентов и баланса обрывался с
  `Connect Timeout Error (attempted address: ru.cheapvibecode.ru:443)
  (UND_ERR_CONNECT_TIMEOUT)`. Теперь плагин обходит упорядоченный список
  кандидатов — сначала `baseURL` маршрута из профильного патча, затем
  `providers.endpoints` — и повторяет только сетевые и временные сбои (`network`,
  `timeout`, HTTP 502/503/504/520–530). Отмена, 401/403, прочие 4xx, битый JSON и
  ошибки конфигурации пробрасываются сразу. Бюджет — `1 + retries` попыток,
  внешний `AbortSignal` прекращает обход немедленно. Сохранённый `baseURL`
  маршрута фолбэком не переписывается: подмена живёт внутри одного запроса.
- **Автоматический фолбэк доменов теперь можно выключить.** `features.domainFallback`
  (булево, по умолчанию `true`) — четвёртый переключатель в группе «Функции».
  Когда он выключен, `providers.endpoints` игнорируются: запросы каталога,
  коэффициентов и баланса и зеркала установщика используют только текущий
  `baseURL` маршрута, а экспериментальная обёртка модели не ставится, даже если
  `providers.modelFallback` равен true. `providers.retries` по-прежнему повторяет
  тот же адрес, а кнопки ручного выбора домена продолжают работать. Переключение
  действует без перезапуска; в отчётах `fallback` остаётся false, потому что
  домен не меняется.
- **Новые настройки:** `providers.endpoints` (список адресов, по умолчанию
  `["https://ru.cheapvibecode.ru/v1", "https://cheapvibecode.ru/v1"]`),
  `providers.retries` (целое 0–10, по умолчанию 5 — число дополнительных
  попыток) и `providers.modelFallback` (булево, по умолчанию `true`). Все три
  поля `.volatile()`, поэтому их правка не перезапускает плагин. Вводящее в
  заблуждение поле `providers.baseURL` убрано из формы настроек: фактический
  адрес всегда брался из маршрута в `llm-pi-ai`, а не из конфига плагина. Сам ключ
  остался читаемым и записываемым для совместимости.
- **Переключение ендпоинта одним кликом.** `POST /cvc/endpoint` с телом
  `{ baseURL }` пишет этот адрес в `providers[catalog.provider].baseURL` строки
  `llm-pi-ai` через `configEditor.edit()`, сохраняя остальные поля, чужие
  маршруты и комментарии файла. Адрес обязан присутствовать в
  `providers.endpoints`, иначе `400`; отсутствующая или неоднозначная строка либо
  маршрут дают `409`. Кэш каталога сбрасывается, и следующий запрос идёт на новый
  домен. Страница настроек рисует по кнопке на домен (подпись — hostname,
  подсказка — полный адрес), отмечает текущий и переключает без «Сохранить».
- **Видно, какой домен реально ответил.** Строки баланса несут `usedDomain`,
  `usedBaseURL`, `fallback`, `attempts` и `attemptDomains`; итог прогона каталога
  — `endpointDomain`, `endpointAttempts` и `endpointFallback`; `GET /cvc/state`
  добавляет `endpoint`, `lastBalance` и `lastModelRequest`. Панель баланса и
  страница настроек показывают ответивший домен и список пробованных — и никогда
  не выдают сконфигурированный адрес за сработавший. Открытие страницы не тратит
  запрос баланса: `lastBalance` — это уже снятый панелью замер.
- **Адреса установщиков тоже переживают падение домена.** Каждый путь из
  `catalog.installerUrls` зеркалится на все origin-кандидаты, поэтому карта
  уровней reasoning читается и при лежащем `ru`-хосте. Обход идёт по доменам и
  начинается с домена, который маршрут использует сейчас, поэтому после ручного
  переключения первым пробуется живой домен, а не `ru`, просто перечисленный в
  `installerUrls`. `levelsSource` сообщает фактически ответивший URL.
- **Инструмент каталога больше не обрывается раньше конца фолбэка.** У
  `cvc_catalog` был таймаут 90 с, хотя один бюджет фолбэка с умолчаниями — это до
  `(1 + retries) × timeoutMs` = 120 с на каталог плюс 180 с на карту уровней. DSH
  обрывал прогон, и агент получал отмену вместо результата. Теперь таймаут —
  `TOOL_TIMEOUT_MS` (600 с): он покрывает худший случай и оставляет место на
  запись патча.
- **Оба пишущих маршрута отвечают свежим состоянием.** `PUT /cvc/config` теперь
  возвращает ещё `configShape`, `endpoint`, `lastBalance` и `lastModelRequest`,
  поэтому сохранение изменённого `providers.endpoints` обновляет кнопки
  переключателя без перезагрузки страницы. Клиентский стор сохраняет
  `configShape` из прежнего состояния, если ответ его не прислал: переключение
  домена строку плагина не трогает, и потерянная подсказка про миграцию с 1.x
  была бы обманом. Чтение баланса из панели теперь тоже заполняет
  `state.lastBalance`, поэтому блок **Последние запросы** показывает ответивший
  домен сразу после ручного обновления.
- **Экспериментально: перехват запросов к модели** (`providers.modelFallback`).
  Плагин подменяет `globalThis.fetch`, потому что `dsh-llm-pi-ai` создаёт клиент
  OpenAI с `fetch: undefined`, и SDK берёт глобальную функцию. Обёртка трогает
  только inference-запросы к хостам CVC — путь обязан заканчиваться на
  `/chat/completions`, `/responses` или `/messages` — и повторяет только сбои фазы
  установления соединения (`UND_ERR_CONNECT_TIMEOUT`, `ECONNREFUSED`, `ENOTFOUND`,
  `EAI_AGAIN`, `ENETUNREACH`, `EHOSTUNREACH`, `ETIMEDOUT`; код ищется по цепочке
  `cause`), перенося запрос на базу следующего кандидата: совпавший `origin` вместе
  с базовым путём заменяется целиком, поэтому endpoint вида
  `https://host/custom/v1` не теряет префикс, а при неопознанной базе подменяется
  только origin. HTTP-ответы, ошибки в середине стрима и отмена сигнала проходят
  насквозь, непереотправляемые тела (`ReadableStream`, async-итераторы)
  отправляются один раз, а обёртка снимается при выключении флага и при остановке
  плагина. `fallback` в отчёте равен true только если домен действительно
  сменился. Каждая установка захватывает своего соседа по цепочке, поэтому
  обёртка, ссылку на которую сохранил чужой плагин, после нашего снятия остаётся
  прозрачной передачей дальше и не зацикливается на себе. Штатный ретрай DSH она
  не заменяет.
- **Графика в README и иконка плагина.** Синтетический `docs/preview.svg` заменён
  скриншотами работающего интерфейса DSH 0.3.0-rc.2: локализованные обложки
  `docs/screenshots/overview.en.png` / `overview.ru.png` и полноразмерные кадры
  страницы настроек, выбора модели, панели баланса и фолбэка. Широкий баннер
  `icon.svg` 640×300 заменён квадратной маркой CheapVibeCode с cheapvibecode.ru
  (viewBox 36×36), читаемой в размере строки плагинов. `docs/DETAIL.md` теперь
  использует реальную обложку.

## [2.0.7] - 2026-12-13

### English

- **Desktop HTTP hotfix:** version 2.0.6 registered `/cvc` on DSH 0.3 but called
  `connection.admit()` again inside the route handler. Live Desktop validation
  returned `503`: the WebServer had already authenticated the request. On DSH
  0.3 the plugin now declares `auth: 'required'` and consumes the `PeerScope`
  passed by WebServer as the handler's third argument, without repeating
  admission. A missing or malformed Peer fails closed with `503`; an aborted
  Peer returns `401`. DSH 0.2.2 keeps the previous `requestRejection()` path.
  This supersedes the direct-admission approach in 2.0.6.

### Русский

- **Hotfix HTTP в Desktop:** версия 2.0.6 регистрировала `/cvc` на DSH 0.3, но
  повторно вызывала `connection.admit()` внутри обработчика маршрута. Живая
  проверка Desktop возвращала `503`: WebServer уже аутентифицировал запрос.
  Теперь на DSH 0.3 плагин объявляет `auth: 'required'` и использует `PeerScope`,
  переданный WebServer третьим аргументом обработчика, не повторяя admission.
  Отсутствующий или некорректный Peer получает `503`, aborted Peer — `401`.
  Для DSH 0.2.2 сохранён прежний путь `requestRejection()`. Этот подход заменяет
  прямой вызов admission из 2.0.6.

## [2.0.6] - 2026-12-13

### English

- **Host HTTP compatibility:** DSH 0.3.0 replaced
  `connection.requestRejection()` with `connection.admit()`, which returns a
  `PeerAdmission`. Version 2.0.5 found neither its old authorizer nor a fallback,
  so it skipped the entire `/cvc` prefix. Host tools still worked, but browser
  state, configuration, coefficients and balance returned `404`. The router now
  uses `connection.admit()` with request headers, method and URL on current DSH,
  and keeps `requestRejection()` for DSH 0.2.2. Unknown or failed admissions are
  rejected as `503`, never treated as authenticated. No setting, catalog rule,
  model limit, or balance-provider request changes.

### Русский

- **Совместимость HTTP на хосте:** в DSH 0.3.0 метод
  `connection.requestRejection()` заменён на `connection.admit()`, возвращающий
  `PeerAdmission`. Версия 2.0.5 не находила ни прежнего авторизатора, ни
  совместимой замены и не регистрировала весь префикс `/cvc`. Инструменты Host
  продолжали работать, но состояние, настройки, коэффициенты и баланс в браузере
  получали `404`. Теперь роутер использует `connection.admit()` с заголовками,
  методом и URL запроса на текущем DSH, а для DSH 0.2.2 сохраняет
  `requestRejection()`. Неизвестное или ошибочное решение admission получает
  `503` и никогда не считается аутентифицированным. Настройки, правила каталога,
  лимиты моделей и запросы баланса к провайдеру не изменились.

## [2.0.5] - 2026-12-13

### English

- **Client compatibility:** the second argument of the browser `apply` is now
  kept separate from the test environment. DSH passes synced configuration
  there; its current Proxy implementation returns a `SyncedConfigRef` for any
  string property, even one absent from the schema. Version 2.0.4 mistook that
  object for a browser `Document` and failed to synchronize the Plugins page
  with `TypeError: documentRef.createElement is not a function`. The plugin now
  uses the browser's actual `document` and `fetch` on both the DSH 0.2.2 and
  0.3.0 lines. No host route, catalog rule, model limit, or setting changes.

### Русский

- **Совместимость клиента:** второй аргумент браузерного `apply` отделён от
  тестового окружения. DSH передаёт в нём синхронизируемую конфигурацию; её
  текущая Proxy-реализация возвращает `SyncedConfigRef` для любого строкового
  свойства, даже отсутствующего в схеме. Версия 2.0.4 принимала этот объект за
  браузерный `Document`, из-за чего синхронизация страницы «Плагины» падала с
  `TypeError: documentRef.createElement is not a function`. Теперь плагин
  использует настоящие `document` и `fetch` браузера в линиях DSH 0.2.2 и
  0.3.0. Хостовые маршруты, правила каталога, лимиты моделей и настройки не
  изменились.

## [2.0.4] - 2026-12-05

### English

- **Catalog:** `maxTokens` of a catalog model is now capped at a quarter of its
  `contextWindow` (`min(max_output_tokens, contextWindow / 4)`) instead of at
  the whole window. DSH uses a model's `maxTokens` as the default request cap
  and reserves it against the window during context compaction, so a model
  whose advertised output is as large as its context (such as
  `kimi-k3.1-pro`) received `maxTokens = contextWindow` and every
  mid-session switch to it failed with `MODEL_SWITCH_COMPACTION_FAILED`. A
  large cap in a small window (`claude-opus-4-6`, 128000 of 200000) failed
  the same way. With DSH's default compaction settings the cap keeps a model
  switchable for windows of 104 026 tokens and larger. A manual `maxTokens`
  inherited from the patch while the catalog is silent is kept as long as DSH
  can still switch to the model. One that blocks switching is reduced to a
  quarter of the window when the window is 104 026 tokens or larger, and the
  run then reports a warning; in a smaller window no value helps, so the manual
  one is left as is. The next synchronization rewrites the affected entries;
  run `cvc_catalog` with action `plan` to see which ones change.
- **Deviation from the CVC installer:** the official `idhw` and `idhl` scripts
  still write `min(max_output_tokens, contextWindow)`. Entries kept through
  `keepModels` are copied from the patch unchanged and are not capped.

### Русский

- **Каталог:** `maxTokens` модели из каталога ограничен четвертью её
  `contextWindow` (`min(max_output_tokens, contextWindow / 4)`), а не всем
  окном. DSH считает `maxTokens` модели лимитом запроса по умолчанию и
  вычитает его из окна при сжатии контекста, поэтому модель с объявленным
  выводом размером в её контекст (например, `kimi-k3.1-pro`) получала
  `maxTokens = contextWindow`, и каждое переключение на неё посреди сессии
  падало с `MODEL_SWITCH_COMPACTION_FAILED`. Модель с крупным лимитом в
  небольшом окне (`claude-opus-4-6`, 128000 из 200000) отказывала по той же
  причине. При настройках сжатия DSH по умолчанию ограничение оставляет модель
  переключаемой при окне от 104 026 токенов. Ручной `maxTokens`, унаследованный
  из патча, пока каталог молчит, остаётся своим, пока DSH может переключиться
  на модель. Мешающий переключению урезается до четверти окна, если окно не
  меньше 104 026 токенов, и прогон об этом предупреждает; в меньшем окне не
  поможет ни одно значение, поэтому ручное остаётся как есть. Следующая
  синхронизация перепишет затронутые записи; какие именно меняются, показывает
  `cvc_catalog` с действием `plan`.
- **Расхождение с установщиком CVC:** официальные скрипты `idhw` и `idhl`
  по-прежнему пишут `min(max_output_tokens, contextWindow)`. Записи из
  `keepModels` переносятся из патча как есть и не ограничиваются.

## [2.0.3] - 2026-12-03

### English

- **Access:** The plugin's web routes use DeepSeek Harness authorization. A
  profile without a compatible authorization service does not expose `/cvc`;
  the agent tools remain available.
- **Catalog:** The read and write use the same configured CVC route. Obsolete
  runs cannot start a new write after the target or settings change, and the
  subagent list is checked separately before it is updated.
- **Settings:** Explicit 2.x values take precedence over flat 1.x values, which
  take precedence over defaults. This preserves settings such as
  `autoSync: false`. Saving returns the configuration actually active in DSH.
- **Balance:** `cvc_balance status` now passes DSH validation when there is no
  reading yet, no spending delta, or a provider could not be read.

### Русский

- **Доступ:** Веб-маршруты плагина используют штатную авторизацию DeepSeek
  Harness. Без совместимого сервиса авторизации `/cvc` не открывается;
  инструменты агента остаются доступны.
- **Каталог:** Чтение и запись используют один настроенный маршрут CVC.
  Устаревший прогон не может начать новую запись после смены цели или настроек
  синхронизации. Список сабагентов проверяется отдельно перед обновлением.
- **Настройки:** Явные значения 2.x важнее плоских ключей 1.x, а старые ключи
  важнее умолчаний. Это сохраняет, например, `autoSync: false`. После
  сохранения плагин возвращает действующие настройки DSH.
- **Баланс:** `cvc_balance status` проходит проверку DSH, даже если замера ещё
  нет, расход не рассчитан или провайдер не ответил.

## [2.0.2] - 2026-11-22

### Fixed

- **A multiplier of `0.001` was shown as `×0`.** The browser badge rounded to two
  decimals, while the host hint and the route printed four, so the two disagreeing
  formats never met in one place. Five models of the live CheapVibeCode catalog
  (`hy4flash`, `glm-5.3-flash`, `nemotron-3-ultra`, `nemotron-3.5-lightning`,
  `nemotron-3.5-super-vl`) carry that multiplier, and `×0` read as "free".
  A multiplier now shows up to three decimals exactly (`×0.001`, `×0.125`); a finer
  value is shown rounded with a tilde (`0.0005` → `×~0.001`), never as `×0`. Host
  and browser share the rule, and exponent notation is never printed.


## [2.0.0] - 2026-11-21

The plugin stops being "catalog sync with a settings page" and becomes three
functions in one package: catalog sync, price coefficients, and balance. Each
function has its own switch in the settings page, and none of them is mounted
while its switch is off — no HTTP route, no timer, no tool, no UI element.

The release also replaces two separately installed plugins. Users who had
`cvc-model-coeff-plugin` and `cvc-balance-plugin` in their profile no longer need
them; the functions they provided are part of this package, and the two
repositories are archived. The originals stay in their own git history and are
still reachable for anyone reading old profiles.

See [docs/UPGRADING.md](docs/UPGRADING.md) for the steps.

### Fixed in 2.0.1

Version 2.0.0 is the first combined release; 2.0.1 carries the fixes found while
running it on a live DSH host. Nothing in the configuration surface changed, so
updating from 2.0.0 is a version bump only.

- **The `cvc_balance` tool declared nullable fields as type unions**
  (`type: ["number", "null"]`). DSH refuses type arrays when a tool is registered,
  and the refusal turned the whole plugin row inactive on a live host ("1 entry
  did not activate"). Missing readings are absent keys, so single types are used
  now, and a test keeps type arrays out of the schema.
- **The plugin with every switch off left its tool behind.** With only the
  balance function enabled, disabling it kept `cvc_balance` registered, because
  the tool list was built once at activation. Deactivation now removes the tool
  through the same coordinator that mounts it.
- **A change to a normal setting remounted all three functions** instead of only
  the one whose section changed; timers and tools were recreated needlessly.
- **`publish.yml`** ran on Node 22, whose npm 10 cannot exchange the Trusted
  Publishing OIDC token (the run failed with `ENEEDAUTH`), and its verification
  step treated the registry's asynchronous processing as a failure. Release
  publishing now runs on Node 24 and polls the registry before judging.
### Added

- Three function switches — `features.catalogSync`, `features.coefficients`,
  `features.balance` — all on by default, all applied without a restart. The
  plugin declares every configuration field as volatile, so DSH reloads the row
  through `loader/volatile-update` and the browser half mounts or unmounts the
  function in the running page.
- A price-multiplier badge (`×0.1` … `×10`) beside every model of the
  CheapVibeCode route in the composer's model menu and on the current-model
  button. The colour follows the host theme and the tooltip names the fast-mode
  multiplier when it differs. A model without a multiplier in the catalog gets
  no badge, and models with the same id under other providers stay undecorated.
- A **CVC balance** button in the sidebar footer with a status dot (all
  providers answered / only some / none), and a draggable panel with one card per
  route: display name, route key, `baseURL`, the credential name and whether the
  key was found, the balance in provider units, and the spend since the previous
  reading. The panel position is remembered in `localStorage` under
  `cvc:panel-pos`; the panel offers **Refresh** and **Reset position**.
- The `cvc_balance` tool for the agent: `status` returns the last snapshot in
  this process without spending a request.
- One shared catalog cache for the three functions. A catalog fetch serves both
  the model list written into the patch and the badges, so a badge refresh does
  not add a second request while the cache is fresh.
- HTTP routes under a single prefix, `/cvc`: `GET /cvc/state`, `PUT
  /cvc/config`, `POST /cvc/run`, `GET /cvc/coefficients`, `GET /cvc/balance`,
  `GET /cvc/health`. The routes reject cross-site requests (`403`), a `PUT`
  without `application/json` (`415`) and a body over 64 KB (`413`).
- A `Config` schema on `@deepseek-ai/schemastery` with the groups `features`,
  `providers`, `catalog`, `coefficients` and `balance`, plus validation for
  values written from the settings page (a `400` answer carries the offending
  field names).
- `GET /cvc/state` reports `configShape`, so a configuration left in the 1.x
  shape is visibly marked as `legacy` and the settings page offers to save once
  to convert it.
- The settings page gains the switch block and the parameter groups **Catalog**,
  **Coefficients**, **Balance** and **Advanced**, with the unsaved-changes marker
  and the last-run summary kept from 1.0.0 (counts, level source, added /
  removed / changed models, allowlist changes, warnings, patch path).
- `README.ru.md` as a full Russian counterpart of `README.md`, `CHANGELOG.md`,
  and the documents `docs/ARCHITECTURE.md`, `docs/UPGRADING.md`,
  `docs/COMPATIBILITY.md`, and a one-picture detail page `docs/DETAIL.md` with
  `docs/preview.svg`.

### Changed

- The row config is grouped: `features.*`, `providers.*` (`match`, `entryId`,
  `apiKeyEnv`, `baseURL`, `timeoutMs`), `catalog.*` (`provider`, `autoSync`,
  `intervalHours`, `startupDelayMs`, `minModelRatio`, `keepModels`,
  `installerUrls`, `syncAllowlist`, `allowlistEntryId`, `levelsCacheMinutes`),
  `coefficients.*` (`refreshMinutes`, `showFast`) and `balance.*`
  (`refreshSeconds`, `showDelta`).
- Providers are found by the host names in `providers.match` (default
  `cheapvibecode.ru`) instead of a single hard-coded host, so a route pointing at
  another CVC host is picked up as well.
- The browser half is compiled from `src/client/**` into `client.js` by
  `tools/build-client.mjs`, and the compiled file is committed. The package
  installs from npm and from git without running a build on the user's machine,
  and no `allowBuilds` permission is needed. CI rebuilds the file and fails when
  the committed copy differs from the sources.
- The host half uses the global `fetch` of the DSH process for every provider
  request; the plugin spawns no process and needs no `ctx.shell`.
- `SECURITY.md` describes the threat model of all three functions, not just the
  catalog.
- The test suite is grouped by module and runs through `node --test test/*.mjs`;
  every one of the 32 test scenarios of 1.0.0 is carried over rather than dropped.

### Fixed

- Invalid values coming from the settings form are now rejected with a `400` and
  the offending field names instead of being folded into defaults by
  normalisation alone.
- The provider lookup is one module for all three functions. Before, a route added
  under a renamed key worked in one surface and not in the others, because each
  plugin had its own copy of the discovery code.
- The installer parser no longer scans the downloaded text with a backtracking
  regular expression; it finds the `const reasoningLevels = {…}` literal
  linearly. The change was first shipped in 1.0.0 after a review of the input
  parsing; it is repeated here because the code was moved.

### Removed

- The old HTTP prefixes `/cvc-catalog-sync`, `/cvc-model-coeff` and
  `/cvc-balance` are no longer served. A browser tab or a script that still calls
  them gets `404`.
- The client occupies only the slots it owns: `conversation.input.model.label`
  stays with its owner, never used by this plugin. The balance function uses
  `sidebar.footer.action`, and the settings page uses `settings.section`,
  `settings.section.icon` and `plugins.bundle.config`.
- The `prepare`-based local build is gone with the two private plugins: this
  package ships its compiled client half and does not run a build script on
  install.
- `cvc-model-coeff-plugin` and `cvc-balance-plugin` are archived; their
  repositories stay online, read-only.

### Upgrading from 1.0.0 / from 1.1.0 of the private plugins

The short version: keep the package name and the row id, let the old flat
configuration load as it is, remove the two old rows from the profile, and save
the settings page once to convert the configuration to the grouped shape.

1. Install or update the package to `2.0.0`. The profile does not need a new row:
   the package name `cvc-catalog-sync-plugin` and the row id `cvc-catalog-sync`
   are unchanged, and the bundle patch of the package inserts the row with the
   three switches turned on.
2. A flat 1.x configuration in the row keeps working. It is normalised into the
   groups on load, and `GET /cvc/state` reports `configShape: 'legacy'`. The
   settings page shows a hint; pressing **Save** once rewrites the row in the
   grouped shape.
3. If `cvc-balance-plugin` is installed, remove its row from the profile patch
   (id `cvc-balance`) and remove the package from `dsh.profile.bundles`. The
   balance function of 2.0.0 reads the same routes and shows the same numbers
   under `GET /cvc/balance`; the old browser half would keep its own button next
   to the new one.
4. If `cvc-model-coeff-plugin` is installed, remove its row (id `cvc-model-coeff`)
   and the package from `dsh.profile.bundles` the same way. The old badge and the
   new badge would both be drawn on the same model rows.
5. Remove the `allowBuilds` entries those two packages needed. This package has
   no install-time build script, so it does not ask for such a permission.
6. Restart DSH once after editing the profile by hand, then hard-reload the tab.
   Later changes of the switches do not need a restart.
7. Check the result: `GET /cvc/health` answers
   `{"ok":true,"version":"2.0.0"}`; the settings page shows three switches on;
   `docs/UPGRADING.md` has the same steps with the commands.

## [1.0.0] - 2026-11-20

First public release.

### Added

- Catalog sync: `GET {baseURL}/models` plus the `reasoningLevels` map of the
  official installer, built into `llm-pi-ai.providers.<provider>.models` by the
  installer's own rules, written through `ctx.configEditor.edit()` and applied
  by `dsh-hmr`.
- The `subagent-model-selection-settings.allowedModels` sync.
- The shrink guard `minModelRatio` and the `keepModels` list.
- The `cvc_catalog` tool with `status`, `plan` and `apply` (and `force`).
- The settings page in two seats, **Settings → CVC** and the bundle page in
  **Plugins**, with Save / Check / Apply / Reset.
- A timer for the automatic run: startup delay and interval.

### Changed

- Input parsing was hardened in the same release: the installer text is scanned
  linearly, slash trimming no longer uses a regular expression, and the settings
  routes were narrowed to the ones the page needs.

[Unreleased]: https://github.com/mikel38487/cvc-catalog-sync-plugin/compare/v2.2.1...HEAD
[2.2.1]: https://github.com/mikel38487/cvc-catalog-sync-plugin/compare/v2.2.0...v2.2.1
[2.2.0]: https://github.com/mikel38487/cvc-catalog-sync-plugin/compare/v2.1.0...v2.2.0
[2.1.0]: https://github.com/mikel38487/cvc-catalog-sync-plugin/compare/v2.0.7...v2.1.0
[2.0.7]: https://github.com/mikel38487/cvc-catalog-sync-plugin/compare/v2.0.6...v2.0.7
[2.0.6]: https://github.com/mikel38487/cvc-catalog-sync-plugin/compare/v2.0.5...v2.0.6
[2.0.5]: https://github.com/mikel38487/cvc-catalog-sync-plugin/compare/v2.0.4...v2.0.5
[2.0.4]: https://github.com/mikel38487/cvc-catalog-sync-plugin/compare/v2.0.3...v2.0.4
[2.0.3]: https://github.com/mikel38487/cvc-catalog-sync-plugin/compare/v2.0.2...v2.0.3
[2.0.2]: https://github.com/mikel38487/cvc-catalog-sync-plugin/releases/tag/v2.0.2
[2.0.0]: https://github.com/mikel38487/cvc-catalog-sync-plugin/compare/v1.0.0...v2.0.0
[1.0.0]: https://github.com/mikel38487/cvc-catalog-sync-plugin/releases/tag/v1.0.0
