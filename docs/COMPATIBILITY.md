# Compatibility

This document lists what the plugin expects from DSH, what happens when one of
those expectations stops holding, and what to change in the code. It is the
maintainer's checklist for a DSH update; the user-facing requirements are in
[README.md](../README.md).

## Version range

| What | Range |
| --- | --- |
| DSH | `>=0.2.2-rc.3 <0.5.0-0` |
| Node.js, plugin runtime | `>=20` |
| Node.js, building `client.js` | `>=22.18` (`tsdown`) |

The DSH range is declared in the top-level `engines.dsh` of `package.json`, beside
`engines.node`. DSH 0.2–0.4 reads that field when installing and activating the
bundle; when it is present, DSH peer dependency ranges do not override it. Keep
the lower prerelease suffix exact: a range written for a final release does not
automatically accept its RC. DSH evaluates the range with
`semver.satisfies(..., { includePrerelease: true })`: the former `<0.4.0` also
matched `0.4.0-rc.1`, while final `0.4.0` would have been refused. Releases before
2.2.1 declared the range under `dsh.engines.dsh`, which DSH ignores; 2.2.1 moved
it to the top-level field.

The development line used for the merge and the original live checks was DSH
`0.2.2-rc.5`: `@deepseek-ai/schemastery` 3.19.0 resolves from the installation
directory, and a volatile field edit arrives as `loader/volatile-update` without a
second `apply`. That covers the mechanics this plugin depends on. Versions 2.0.5
and 2.0.7 check the browser entry and host HTTP authorization against DSH
`0.3.0-rc.1`. Version 2.2.1 is checked against DSH `0.4.0-rc.1`: the upgrade
guides from `0.3.0-rc.2` through `0.4.0-alpha.3`, the installed sources, the real
`evaluatePluginCompatibility`, the live Host tool, the Client registrations and a
standalone smoke against the installed `WebServer`. Every other slot and service
listed in this document was exercised by the test suites against fakes of the
shapes named here, not against a second DSH release.

The browser entry accepts `apply(ctx, config)`. DSH 0.2.2 supplies the ordinary
plugin configuration there. DSH `0.3.0-rc.1` supplies a synced-configuration
Proxy whose string-property reads return a `SyncedConfigRef`, even for a property
absent from the schema. Do not probe this argument for `document`, `fetch`, or
other browser globals: read those from `globalThis`. The third `env` argument in
`src/client/index.js` exists only for the plugin's own tests and is never supplied
by DSH.

The host HTTP router has the same split. DSH 0.2.2 authorizes requests through
`connection.requestRejection({ headers })`. On DSH 0.3, `WebServer` owns
admission for a route declared with `auth: 'required'` and passes the resulting
`PeerScope` to the handler. `lib/http.js` consumes that Peer and never calls
`connection.admit()` again; the method's presence is used only to identify the
new contract. A missing or malformed Peer returns `503`, an aborted Peer `401`.
Without either authorization contract the plugin deliberately does not register
`/cvc`, while host tools remain available.

### DSH 0.4.0-rc.1

The upgrade guides from `0.3.0-rc.2` through `0.4.0-alpha.3` were read against the
plugin's surfaces. The applicable items and their outcome:

| Guide item | Outcome |
| --- | --- |
| `cordis-event-options` (0.4.0-alpha.1) | no change: the plugin's `ctx.on('loader/volatile-update', ...)` has no third argument |
| `cordis-associate-colon` (0.4.0-alpha.1) | no change: the plugin injects plain service keys (`webServer`, `connection`, `settings`, `configEditor`, `tools`, `credentials`, `agentDefaultModel`) |
| `compaction-pressure-trigger` (0.4.0-alpha.1) | no code change; see the note below |
| `pi-ai-1-11-model-catalog` (0.4.0-alpha.1) | not applicable: the plugin writes its own `models` list into the CVC route; the built-in pi-ai catalog is not used |
| `cordis-std-timer` (0.4.0-alpha.2) | no change: the plugin uses global timers and does not inject `timer` |
| `llm-type-map-declarations` (0.4.0-alpha.3) | not applicable: the plugin declares no LLM map entries |
| `compaction-basic-retain-keys` (0.3.0-rc.4) | no code change: the plugin does not configure `compaction-basic`; this is why the 78 020-token budget is exact only for 0.2.2–0.3.0-rc.3 with the default policy (`retainTail` defaults to `false` from 0.3.0-rc.4) |
| `compaction-summary-output-room` (0.3.0-rc.4) | no code change: the plugin does not configure `compaction-basic`; the check applies to the compaction policy, not the model's `maxTokens` |
| `credentials-required-at-startup` (0.3.0-rc.4) | not applicable: the `credentials` row is DSH-owned; the plugin injects the service but does not create or remove the row |
| `tool-registry-selector` (0.3.0-rc.4) | not applicable: the plugin calls `ctx.tools.register` and does not compose a preset or profile tool registry |
| `pi-ai-1-10-model-catalog` (0.3.0-rc.2) | not applicable: built-in pi-ai catalog; the CVC route uses its own `models` list |
| `transcript-width-variables` (0.4.0-alpha.2) | not applicable: the plugin renders in Settings and the sidebar, not in the Chat transcript |

The remaining guides in those directories concern agent lifecycle, sessions,
workspaces, Forge, Computer Use, the chat transcript, team mode, schedules and the
PTC runtime; the plugin uses none of those surfaces.

Checked in the installed `0.4.0-rc.1` sources: `WebRoute` still accepts
`auth: 'required'` and passes a `PeerScope` with the same members (`id`, `ctx`,
`principal`, `signal`, `interactions`, `dispose`) to the handler;
`configEditor.edit/insert`, `credentials.resolve/describe/set`,
`agentDefaultModel.saveSelection`, `tools.register`,
`settings.configure({ auto: false })` and `loader/volatile-update` keep their
signatures; the `settings.section`, `settings.section.icon`,
`plugins.bundle.config` and `sidebar.footer.action` slots exist; `ModelSelect.tsx`
still writes `data-provider-id` and `data-model-id`; the used `--dsw-alias-*`
variables, including `--dsw-alias-bg-layer-3`, are still defined. `llm-pi-ai`
still accepts the model fields the plugin writes (`name`, `contextWindow`,
`maxTokens`, `input`, `reasoningEfforts`, `compat`) and the same reasoning levels
(`off/minimal/low/medium/high/xhigh/max`).

A standalone smoke against the installed `0.4.0-rc.1` `WebServer` and the plugin's
router passed: a valid `PeerScope` returned `200`, a missing cookie `401`, a
cross-site request `403`, an allow-without-Peer `503`, an aborted Peer `401`, a
malformed Peer `503`, and the plugin made zero repeated `admit()` calls.

DSH 0.4 changed `compaction-basic`: the pressure trigger is now
`floor(min(W × thresholdRatio, W − headroomTokens))` (defaults `0.9` and
`32768`) and no longer deducts the request output cap `O`; the summary request
must leave `minSummaryTokens` of output, and a window no larger than `O` is an
error only under `retainTail: true` with `retainRatio`. The plugin keeps
`capMaxTokens` (a quarter of the window) as a conservative output cap and for
the earlier supported lines: the 78 020-token budget rule was exact for DSH
0.2.2–0.3.0-rc.3 with the default policy, while DSH 0.3.0-rc.4 already changed
the default retention form to `retainTail: false`. On 0.4 the cap is not
required to avoid `MODEL_SWITCH_COMPACTION_FAILED`. `keepOrCapInheritedMaxTokens`
still trims an inherited manual value when `W − O < 78 020`; its warning names
`DSH 0.2.2–0.3.0-rc.3`.

Node 22.18 is needed only to rebuild the browser half. The published package
contains the compiled `client.js`, so users on Node 20 never run the build, and
installing from npm or from git starts no build script at all.

## Client modules declared in the manifest

`package.json` declares `dsh.client.inject`:

| Module | Needed for | If it is missing |
| --- | --- | --- |
| `@deepseek-ai/dsh-client-ui-settings` | the settings page and its navigation icon | no settings page and no bundle block; catalog sync, coefficients and balance still run on the host, but cannot be switched from the UI |
| `@deepseek-ai/dsh-client-ui-sidebar` | the balance button and panel | no button and no panel; catalog sync and coefficients are unaffected |
| `@deepseek-ai/dsh-client-ui-model-selection` | the coefficient badges | no badges; catalog sync and balance are unaffected |

The client half also exports `inject = ['slots', 'locale']` itself. That export is
what makes `ctx.slots` and `ctx.locale` connected properties of the Cordis
context. A client half that exports only `apply` gets `ctx.slots === undefined`
and its registrations silently disappear — this is a Cordis contract, not a DSH
choice, and it is the reason the `inject` export must not be removed.

## UI surfaces the plugin leans on

These are host-side slots and DOM attributes, not a stable public API. Each row
names the surface, what the plugin does with it, and the symptom when it changes.

| Surface | Used for | Symptom if it changes |
| --- | --- | --- |
| `settings.section` | the **Settings → CVC** page (id `cvc`, order 25) | the section disappears from settings navigation; everything else keeps working, and the plugin can still be configured by editing the profile patch |
| `settings.section.icon` | the icon of that section | the section shows without the plugin icon, or the icon slot rejects the registration |
| `plugins.bundle.config` | the configuration block on the bundle page in **Plugins** (key = package name, `view: 'summary'` for the one-line form) | the block is not drawn on the plugin page; the settings section is still there |
| `sidebar.footer.action` | the **CVC balance** button and its panel (id `cvc-balance`, order 5) | no balance button; the balance route still answers `GET /cvc/balance`, and the `cvc_balance` tool still works |
| `data-model-id` on a model row | the key the badge looks up in the coefficient map | no badges, because the badge does not know which model the row belongs to |
| `data-provider-id` on the same row | the check that the row belongs to a CVC provider | no badges; the plugin never decorates a model of another provider |
| `conversation.input.model.label` | **not used** — deliberately left to its owner | nothing: the plugin does not register there, so a change to that slot cannot break it |
| `shell.overlay` | **not used** — DSH, in the supported range, exposes no public overlay slot; the balance panel is positioned inside `sidebar.footer.action` with `position: fixed` | nothing today. If a real overlay slot appears, moving the panel there would be the cleaner option, and the panel code is the only part to change |
| `--dsw-alias-*` CSS variables | all colours of the page, badges and panel | styling loses contrast but stays readable; the variables are also what keeps the light theme working |

## Host services the plugin uses

| Service | Used by | What it provides | If it changes |
| --- | --- | --- | --- |
| `ctx.webServer.register` | `lib/http.js` | route registration under `/cvc` | no HTTP routes: the settings page cannot load or save, badges and balance stay empty |
| `ctx.webServer.register` with `auth: 'required'` and its `PeerScope` (DSH 0.3) / `ctx.connection.requestRejection` (DSH 0.2.2) | `lib/http.js` | DSH authorization before dispatching any `/cvc` route | the prefix is not registered without a compatible service; enabled tools remain available |
| `ctx.configEditor` (`entries`, `configuration`, `edit`, `insert`, `documentPath`) | `lib/state.js`, `lib/catalog-sync.js`, `lib/onboarding.js` | reading the patch layers and writing the plugin row, `llm-pi-ai.models`, `allowedModels`, the whole provider profile, and inserting a missing `llm-pi-ai` row | saves, catalog applies and onboarding fail; nothing is written. Without `insert`, onboarding still edits an existing row but cannot create a missing one |
| `ctx.credentials.resolve` | `lib/providers.js`, `lib/onboarding.js` | resolving a key by name | catalog, balance and installer runs fail with a "credential is not configured" error; no key is ever read another way |
| `ctx.credentials.describe` | `lib/onboarding.js` | the onboarding block state: `configured`, `source`, `writable`, no value | the block shows "key not configured"; the key stays usable |
| `ctx.credentials.set` | `lib/onboarding.js` | storing the key typed into the onboarding form | onboarding cannot store a new key; it reports that the profile was not changed |
| `ctx.agentDefaultModel.saveSelection` | `lib/onboarding.js` | choosing the CVC model as the default | onboarding edits the `agent-default-model` row itself; if that row is missing too, it reports a warning |
| `ctx.settings.configure({ auto: false })` | `index.js` | keeping the plugin row out of the automatic settings form | the row may be rendered twice |
| `loader/volatile-update` | `index.js` | applying a changed row without a restart | switches stop taking effect live; the plugin would need a restart after each change |
| `ctx.slots.inject` / `ctx.slots.register` | `src/client/index.js` | registering the page, the bundle block and the balance button | the affected surface is not registered; the rest keeps working |
| `ctx.locale.register` / `ctx.locale.bind` | `src/client/index.js` | the en/ru dictionaries, including the section label | the interface falls back to dictionary keys or loses the section title |
| `window.__ModuleLoader__.load` | `tools/build-client.mjs` | the wrapper the DSH client loader expects | the browser half does not load; `client.js` is not registered |

## Experimental private contract: the global `fetch`

`providers.modelFallback` wraps `globalThis.fetch` in the host process while
`features.domainFallback` is on (both default to true). This is
**not** a DSH API and is not covered by any compatibility promise — it is an
experiment that depends on a chain of private implementation details, verified
against the DSH 0.3 and pi-ai sources:

| Assumption | Where it comes from | If it stops holding |
| --- | --- | --- |
| model requests go through the global `fetch` | `dsh-llm-pi-ai` → pi-ai `openai-completions` → `new OpenAI({ baseURL, fetch: undefined })`; the SDK takes `globalThis.fetch` when it builds a client for a stream | the wrapper never matches; model requests go through untouched and DSH's own retry is the only one |
| the call shape is `fetch(url, init)` with a URL **string** | the OpenAI SDK | a `Request` object is passed straight to the original `fetch`, again without interception |
| `init.body` is a JSON string, so it can be sent again | the OpenAI SDK | a `ReadableStream` or async-iterable body is detected and sent once, without a retry |
| connection failures reject with a `code` on the error or on its `cause` | undici / `node:net` | the error is not classified as a connection failure and is rethrown at once |
| the inference paths end with `/chat/completions`, `/responses` or `/messages` | the OpenAI-compatible and Anthropic-compatible surfaces CVC exposes | a new path is simply not intercepted; nothing else breaks |

The wrapper is defensive on purpose: it only ever rewrites a request whose host is
already a CVC candidate (replacing the matched candidate base, or only the origin
when no base matches), it never rewrites the stored `baseURL`, and it removes
itself when the flag is turned off or the plugin stops — and only if
`globalThis.fetch` is still ours, so another plugin's wrapper is left in place.
Each install captures its own neighbour in the chain at install time, so a
wrapper another plugin kept a reference to stays a transparent pass-through after
our removal instead of recursing, and re-installing on top of a foreign wrapper
still reaches the network. The worst realistic failure is therefore "the
interception stops doing anything", not "a broken request".

Turn it off with `providers.modelFallback: false` if a DSH or pi-ai update makes
model requests behave oddly; turning off `features.domainFallback` removes the
wrapper as well. Nothing else in the plugin depends on the model flag.

## What to do when DSH changes

1. Start with the console of the DSH web UI. Each surface fails independently, so
   the first error names the slot or service that moved.
2. Check `dsh.client.inject` in `package.json` against the client modules the
   current DSH ships. A module that was merged or renamed must be updated there,
   and the corresponding import in `src/client/**` must follow.
3. Check the slot names against the DSH client packages of that version
   (`dsh-client-ui-settings`, `dsh-client-ui-sidebar`,
   `dsh-client-ui-model-selection`). A renamed slot is a one-line change in
   `src/client/index.js`; nothing in the host half depends on it.
4. If `ctx.configEditor` changes, `lib/state.js` and `lib/catalog-sync.js` are the
   only files to touch. Keep the rule that the current value is read inside the
   edit callback: it is what makes the write safe next to a concurrent edit.
5. If the model selector stops writing `data-model-id` or `data-provider-id`, the
   badges need another way to identify a row. Do not guess by visible text: the
   same model id can belong to another provider.
6. If the theme tokens are renamed, `src/client/css.js` is the only file with
   colours. Keep using tokens; hard-coded colours would break the light theme.
7. If pi-ai starts passing its own `fetch` to the OpenAI client, the model-request
   interception in `lib/model-fallback.js` stops matching. Check the assumptions in
   the table above before touching the module.
8. Run the tests after the change. `test/client-render.test.mjs` mounts the page
   on a fake React and fails when a registration shape changes;
   `test/gating.test.mjs` fails when the volatile path stops mounting or
   unmounting a function; `test/model-fallback.test.mjs` fails when the wrapper
   stops restoring the global `fetch`.

## Deliberate non-dependencies

- **No Remote namespaces.** The browser-side Remote table is built into DSH from
  its own packages, so a third-party plugin cannot add an entry. The plugin owns
  HTTP routes instead and uses `fetch`, the same way `dshmarket` does.
- **No `ctx.shell`.** The catalog and the balance are read with the host
  process's ordinary `fetch`. The plugin does not spawn a process.
- **No build on install.** `client.js` is committed. `prepare` is not used, so
  pnpm does not ask for `allowBuilds` and the profile does not need a build
  permission for this package.
- **No `modelOverrides` support.** DSH does not accept `modelOverrides` beside a
  `models` list; a route configured that way is refused with an explicit error
  instead of being silently rewritten.

## Compatibility history

| Plugin version | DSH range | Notes |
| --- | --- | --- |
| 2.2.1 | `>=0.2.2-rc.3 <0.5.0-0` | moved the range to the top-level `engines.dsh`, widened it for DSH 0.4; checked on DSH 0.4.0-rc.1 |
| 2.2.0 | `>=0.2.2-rc.3 <0.4.0` | CVC route resolved by `baseURL` (`catalog.provider` is an optional hint), **Connect CheapVibeCode** onboarding block and `POST /cvc/onboard` |
| 2.1.0 | `>=0.2.2-rc.3 <0.4.0` | domain failover with the `features.domainFallback` switch, `POST /cvc/endpoint`, and the experimental `globalThis.fetch` wrapper for model requests (`providers.modelFallback`) |
| 2.0.7 | `>=0.2.2-rc.3 <0.4.0` | uses WebServer `auth: 'required'` and its `PeerScope`; retains `requestRejection`; checked on DSH 0.3.0-rc.1 |
| 2.0.6 | `>=0.2.2-rc.3 <0.4.0` | direct `connection.admit` experiment; superseded by 2.0.7 after the Desktop live check returned 503 |
| 2.0.5 | `>=0.2.2-rc.3 <0.4.0` | accepts the synced-config argument of the browser `apply`; checked on DSH 0.3.0-rc.1 |
| 2.0.0 | `>=0.2.2-rc.3 <0.4.0` | three functions, routes under `/cvc`, grouped config |
| 1.0.0 | `>=0.2.2-rc.3 <0.4.0` | catalog sync only, flat config, routes under `/cvc-catalog-sync` |

The private `cvc-model-coeff-plugin` 1.0.0 and `cvc-balance-plugin` 1.1.0 were
built for the 0.1.x line; their functions are ported here and the repositories are
archived.

Before 2.2.1 the range was declared under `dsh.engines.dsh`, which DSH ignores;
the older rows list what those releases declared.

---

# Совместимость

Этот документ перечисляет, что плагин ожидает от DSH, что происходит, когда
ожидание перестаёт выполняться, и что менять в коде. Это памятка сопровождающего
к обновлению DSH; требования для пользователя — в [README.ru.md](../README.ru.md).

## Диапазон версий

| Что | Диапазон |
| --- | --- |
| DSH | `>=0.2.2-rc.3 <0.5.0-0` |
| Node.js, работа плагина | `>=20` |
| Node.js, сборка `client.js` | `>=22.18` (`tsdown`) |

Линия разработки, на которой шло слияние и исходные живые проверки, — DSH
`0.2.2-rc.5`: `@deepseek-ai/schemastery` 3.19.0 разрешается из каталога
установки, а правка volatile-поля приходит событием `loader/volatile-update` без
повторного `apply`. Это покрывает механику, от которой плагин зависит. Версии
2.0.5 и 2.0.7 дополнительно проверяют браузерную точку входа и HTTP-авторизацию
на хосте на DSH `0.3.0-rc.1`. Версия 2.2.1 проверена на DSH `0.4.0-rc.1`:
upgrade-guide с `0.3.0-rc.2` по `0.4.0-alpha.3`, исходники установленной версии,
настоящая `evaluatePluginCompatibility`, живой инструмент Host, клиентские
регистрации и standalone smoke на установленном `WebServer`. Все остальные слоты
и сервисы из этого документа проверены наборами тестов на подделках с описанными
здесь формами, а не на втором релизе DSH.

Браузерная точка входа принимает `apply(ctx, config)`. DSH 0.2.2 передаёт туда
обычную конфигурацию плагина. DSH `0.3.0-rc.1` передаёт Proxy синхронизируемой
конфигурации, чтение строкового свойства которого возвращает `SyncedConfigRef`,
даже если такого свойства нет в схеме. Не нужно искать в этом аргументе `document`,
`fetch` или другие браузерные глобалы: их следует читать из `globalThis`. Третий
аргумент `env` в `src/client/index.js` существует только для собственных тестов
плагина; DSH его не передаёт.

У HTTP-роутера на хосте то же разделение. DSH 0.2.2 проверяет запрос через
`connection.requestRejection({ headers })`. На DSH 0.3 `WebServer` сам выполняет
admission для маршрута с `auth: 'required'` и передаёт полученный `PeerScope` в
обработчик. `lib/http.js` использует этот Peer и не вызывает
`connection.admit()` повторно; наличие метода служит только признаком нового
контракта. Отсутствующий или некорректный Peer получает `503`, aborted Peer —
`401`. Если нет ни одного совместимого контракта авторизации, префикс `/cvc`
намеренно не регистрируется, а инструменты Host остаются доступными.

Диапазон DSH объявлен в верхнеуровневом `engines.dsh` файла `package.json`, рядом
с `engines.node`. DSH 0.2–0.4 читает это поле при установке и активации бандла;
если оно задано, peer-зависимости на пакеты DSH его не переопределяют. Суффикс
prerelease в нижней границе нужно сохранять точно: диапазон для финального
релиза не обязан принимать его RC. DSH проверяет диапазон через
`semver.satisfies(..., { includePrerelease: true })`: прежний `<0.4.0` тоже
принимал `0.4.0-rc.1`, а вот финальный `0.4.0` был бы отклонён. До 2.2.1
диапазон лежал в `dsh.engines.dsh`, которое DSH игнорирует; 2.2.1 перенёс его в
верхнеуровневое поле.

### DSH 0.4.0-rc.1

Upgrade-guide с `0.3.0-rc.2` по `0.4.0-alpha.3` прочитаны против поверхностей
плагина. Применимые пункты и результат:

| Пункт guide | Результат |
| --- | --- |
| `cordis-event-options` (0.4.0-alpha.1) | правка не нужна: у `ctx.on('loader/volatile-update', ...)` плагина нет третьего аргумента |
| `cordis-associate-colon` (0.4.0-alpha.1) | правка не нужна: плагин инжектит обычные ключи сервисов (`webServer`, `connection`, `settings`, `configEditor`, `tools`, `credentials`, `agentDefaultModel`) |
| `compaction-pressure-trigger` (0.4.0-alpha.1) | правок кода нет; см. примечание ниже |
| `pi-ai-1-11-model-catalog` (0.4.0-alpha.1) | не применимо: плагин пишет собственный список `models` в маршрут CVC, встроенный каталог pi-ai не используется |
| `cordis-std-timer` (0.4.0-alpha.2) | правка не нужна: плагин использует глобальные таймеры и не инжектит `timer` |
| `llm-type-map-declarations` (0.4.0-alpha.3) | не применимо: плагин не объявляет записи LLM-карт |
| `compaction-basic-retain-keys` (0.3.0-rc.4) | правок кода нет: плагин не настраивает `compaction-basic`; поэтому бюджет 78 020 точен только для 0.2.2–0.3.0-rc.3 с политикой по умолчанию (`retainTail` по умолчанию `false` с 0.3.0-rc.4) |
| `compaction-summary-output-room` (0.3.0-rc.4) | правок кода нет: плагин не настраивает `compaction-basic`; проверка относится к политике сжатия, а не к `maxTokens` модели |
| `credentials-required-at-startup` (0.3.0-rc.4) | не применимо: строка `credentials` принадлежит DSH; плагин инжектит сервис, но не создаёт и не удаляет строку |
| `tool-registry-selector` (0.3.0-rc.4) | не применимо: плагин вызывает `ctx.tools.register` и не собирает реестр инструментов пресета или профиля |
| `pi-ai-1-10-model-catalog` (0.3.0-rc.2) | не применимо: встроенный каталог pi-ai; маршрут CVC использует собственный список `models` |
| `transcript-width-variables` (0.4.0-alpha.2) | не применимо: плагин рисует в настройках и сайдбаре, а не в ленте чата |

Остальные guide этих каталогов касаются жизненного цикла агента, сессий, рабочих
пространств, Forge, Computer Use, ленты чата, командного режима, расписаний и
PTC-рантайма; плагин эти поверхности не использует.

Проверено в исходниках установленной `0.4.0-rc.1`: `WebRoute` по-прежнему
принимает `auth: 'required'` и передаёт обработчику `PeerScope` с теми же
членами (`id`, `ctx`, `principal`, `signal`, `interactions`, `dispose`);
`configEditor.edit/insert`, `credentials.resolve/describe/set`,
`agentDefaultModel.saveSelection`, `tools.register`,
`settings.configure({ auto: false })` и `loader/volatile-update` сохранили
сигнатуры; слоты `settings.section`, `settings.section.icon`,
`plugins.bundle.config` и `sidebar.footer.action` существуют; `ModelSelect.tsx`
по-прежнему пишет `data-provider-id` и `data-model-id`; используемые переменные
`--dsw-alias-*`, включая `--dsw-alias-bg-layer-3`, по-прежнему определены.
`llm-pi-ai` по-прежнему принимает поля моделей, которые пишет плагин (`name`,
`contextWindow`, `maxTokens`, `input`, `reasoningEfforts`, `compat`), и те же
уровни мышления (`off/minimal/low/medium/high/xhigh/max`).

Standalone smoke на установленном `WebServer` `0.4.0-rc.1` и роутере плагина
прошёл: валидный `PeerScope` вернул `200`, отсутствующая cookie — `401`,
межсайтовый запрос — `403`, allow без Peer — `503`, aborted Peer — `401`,
некорректный Peer — `503`, повторных вызовов `admit()` из плагина — ноль.

DSH 0.4 изменил `compaction-basic`: порог давления теперь
`floor(min(W × thresholdRatio, W − headroomTokens))` (по умолчанию `0.9` и
`32768`) и больше не вычитает лимит вывода запроса `O`; запрос суммаризации
должен оставлять `minSummaryTokens` вывода, а окно не больше `O` — ошибка только
при `retainTail: true` с `retainRatio`. Плагин сохраняет `capMaxTokens` (четверть
окна) как консервативный лимит вывода и для ранних поддерживаемых линий: правило
бюджета 78 020 было точным для DSH 0.2.2–0.3.0-rc.3 с политикой по умолчанию, а
DSH 0.3.0-rc.4 уже сменил форму хвоста по умолчанию на `retainTail: false`. На
0.4 он не нужен для обхода `MODEL_SWITCH_COMPACTION_FAILED`.
`keepOrCapInheritedMaxTokens` по-прежнему урезает унаследованное ручное значение
при `W − O < 78 020`; его предупреждение называет `DSH 0.2.2–0.3.0-rc.3`.

Node 22.18 нужен только для пересборки браузерной половины. Опубликованный
пакет содержит собранный `client.js`, поэтому пользователь на Node 20 сборку не
запускает, а установка из npm и из git вообще не запускает скриптов сборки.

## Клиентские модули, объявленные в манифесте

`package.json` объявляет `dsh.client.inject`:

| Модуль | Зачем нужен | Если его нет |
| --- | --- | --- |
| `@deepseek-ai/dsh-client-ui-settings` | страница настроек и её значок в навигации | нет страницы настроек и блока бандла; синхронизация каталога, коэффициенты и баланс на хосте работают, но переключить их из интерфейса нечем |
| `@deepseek-ai/dsh-client-ui-sidebar` | кнопка и панель баланса | нет кнопки и панели; синхронизация каталога и коэффициенты не затронуты |
| `@deepseek-ai/dsh-client-ui-model-selection` | бейджи коэффициентов | нет бейджей; синхронизация каталога и баланс не затронуты |

Сама клиентская половина ещё экспортирует `inject = ['slots', 'locale']`. Этот
экспорт и делает `ctx.slots` и `ctx.locale` подключёнными свойствами контекста
Cordis. Половина, экспортирующая только `apply`, получает `ctx.slots ===
undefined`, и её регистрации молча исчезают — это контракт Cordis, а не выбор
DSH, и поэтому экспорт `inject` нельзя убирать.

## Поверхности интерфейса, на которые опирается плагин

Это слоты хоста и атрибуты DOM, а не стабильный публичный API. В каждой строке —
поверхность, что с ней делает плагин и что будет видно, если она изменится.

| Поверхность | Для чего | Симптом при изменении |
| --- | --- | --- |
| `settings.section` | страница **Настройки → CVC** (id `cvc`, order 25) | раздел исчезает из навигации настроек; всё остальное работает, а настроить плагин можно правкой профильного патча |
| `settings.section.icon` | значок этого раздела | раздел показывается без значка плагина либо слот отклоняет регистрацию |
| `plugins.bundle.config` | блок конфигурации на странице бандла в **«Плагинах»** (ключ — имя пакета, `view: 'summary'` для однострочного вида) | блок не рисуется на странице плагина; раздел настроек остаётся |
| `sidebar.footer.action` | кнопка **CVC баланс** и её панель (id `cvc-balance`, order 5) | нет кнопки баланса; маршрут `GET /cvc/balance` по-прежнему отвечает, инструмент `cvc_balance` работает |
| `data-model-id` на строке модели | ключ, по которому бейдж ищет модель в карте коэффициентов | нет бейджей: бейдж не знает, какой модели принадлежит строка |
| `data-provider-id` на той же строке | проверка, что строка принадлежит провайдеру CVC | нет бейджей; модель чужого провайдера плагин не украшает никогда |
| `conversation.input.model.label` | **не используется** — намеренно оставлен владельцу | ничего: плагин туда не регистрируется, и изменение слота его не ломает |
| `shell.overlay` | **не используется** — в поддерживаемом диапазоне DSH нет публичного слота оверлея; панель баланса позиционируется внутри `sidebar.footer.action` через `position: fixed` | сегодня — ничего. Если настоящий слот оверлея появится, перенести панель туда будет чище, и менять придётся только код панели |
| CSS-переменные `--dsw-alias-*` | все цвета страницы, бейджей и панели | оформление теряет контраст, но остаётся читаемым; эти же переменные обеспечивают работу светлой темы |

## Сервисы хоста, которые использует плагин

| Сервис | Кем используется | Что даёт | Если изменится |
| --- | --- | --- | --- |
| `ctx.webServer.register` | `lib/http.js` | регистрацию маршрутов под `/cvc` | нет HTTP-маршрутов: страница настроек не загрузится и не сохранит, бейджи и баланс останутся пустыми |
| `ctx.webServer.register` с `auth: 'required'` и его `PeerScope` (DSH 0.3) / `ctx.connection.requestRejection` (DSH 0.2.2) | `lib/http.js` | штатную проверку доступа DSH до вызова любого обработчика `/cvc` | без совместимого сервиса префикс не регистрируется; включённые инструменты остаются доступны |
| `ctx.configEditor` (`entries`, `configuration`, `edit`, `insert`, `documentPath`) | `lib/state.js`, `lib/catalog-sync.js`, `lib/onboarding.js` | чтение слоёв патча и запись строки плагина, `llm-pi-ai.models`, `allowedModels`, профиля провайдера целиком и вставка отсутствующей строки `llm-pi-ai` | сохранение, применение каталога и онбординг падают; ничего не записывается. Без `insert` онбординг всё ещё правит существующую строку, но не может создать отсутствующую |
| `ctx.credentials.resolve` | `lib/providers.js`, `lib/onboarding.js` | разрешение ключа по имени | прогоны каталога, баланса и установщика падают с ошибкой «credential is not configured»; другим способом ключ не читается никогда |
| `ctx.credentials.describe` | `lib/onboarding.js` | состояние блока онбординга: `configured`, `source`, `writable`, без значения | блок показывает «ключ не настроен»; сам ключ остаётся рабочим |
| `ctx.credentials.set` | `lib/onboarding.js` | сохранение ключа, введённого в форме онбординга | онбординг не может сохранить новый ключ; сообщает, что профиль не изменён |
| `ctx.agentDefaultModel.saveSelection` | `lib/onboarding.js` | выбор модели CVC по умолчанию | онбординг сам правит строку `agent-default-model`; если нет и её, сообщает предупреждение |
| `ctx.settings.configure({ auto: false })` | `index.js` | не показывать строку плагина в автоматической форме настроек | строка может отрисоваться дважды |
| `loader/volatile-update` | `index.js` | применение изменённой строки без перезапуска | переключатели перестают действовать на лету; после каждого изменения нужен перезапуск |
| `ctx.slots.inject` / `ctx.slots.register` | `src/client/index.js` | регистрацию страницы, блока бандла и кнопки баланса | соответствующая поверхность не регистрируется; остальное работает |
| `ctx.locale.register` / `ctx.locale.bind` | `src/client/index.js` | словари en/ru, включая подпись раздела | интерфейс покажет ключи словаря или потеряет заголовок раздела |
| `window.__ModuleLoader__.load` | `tools/build-client.mjs` | обёртку, которую ждёт загрузчик клиента DSH | браузерная половина не загрузится; `client.js` не зарегистрируется |

## Экспериментальный приватный контракт: глобальный `fetch`

`providers.modelFallback` подменяет `globalThis.fetch` в процессе хоста, пока
включён `features.domainFallback` (оба флага по умолчанию true). Это
**не** API DSH и никаким обещанием совместимости не покрыто — эксперимент
держится на цепочке приватных деталей реализации, проверенной по исходникам
DSH 0.3 и pi-ai:

| Допущение | Откуда оно взялось | Если перестанет выполняться |
| --- | --- | --- |
| запросы к модели идут через глобальный `fetch` | `dsh-llm-pi-ai` → pi-ai `openai-completions` → `new OpenAI({ baseURL, fetch: undefined })`; SDK берёт `globalThis.fetch` при создании клиента на стрим | обёртка ни с чем не совпадёт; запросы к модели пойдут насквозь, и единственным повтором останется штатный ретрай DSH |
| форма вызова — `fetch(url, init)` с адресом-**строкой** | OpenAI SDK | объект `Request` передаётся в оригинальный `fetch` как есть, тоже без перехвата |
| `init.body` — JSON-строка, поэтому тело можно отправить ещё раз | OpenAI SDK | тело-`ReadableStream` или async-итератор распознаётся и отправляется один раз, без повтора |
| сбой подключения отклоняется ошибкой с `code` на ней или на её `cause` | undici / `node:net` | ошибка не классифицируется как сбой подключения и пробрасывается сразу |
| inference-пути заканчиваются на `/chat/completions`, `/responses` или `/messages` | OpenAI- и Anthropic-совместимые поверхности CVC | новый путь просто не перехватывается; больше ничего не ломается |

Обёртка намеренно оборонительная: она переписывает только запрос, чей хост уже
есть среди кандидатов CVC (заменяя совпавшую базу кандидата, а если база не
опознана — только origin), никогда не переписывает сохранённый `baseURL` и
снимает себя при выключении флага и при остановке плагина — причём только если на
`globalThis.fetch` всё ещё она, поэтому чужая обёртка остаётся на месте. Каждая
установка захватывает своего соседа по цепочке на момент установки, поэтому
обёртка, ссылку на которую сохранил чужой плагин, после нашего снятия остаётся
прозрачной передачей дальше и не зацикливается, а повторная установка поверх
чужой обёртки всё равно доходит до сети. Реалистичный худший исход — «перехват
перестал что-либо делать», а не «сломанный запрос».

Выключите `providers.modelFallback: false`, если обновление DSH или pi-ai
сделало запросы к модели странными; выключение `features.domainFallback` тоже
снимает обёртку. Больше от этого флага в плагине ничего не зависит.

## Что делать при обновлении DSH

1. Начните с консоли веб-интерфейса DSH. Каждая поверхность отказывает
   независимо, поэтому первая ошибка называет слот или сервис, который переехал.
2. Сверьте `dsh.client.inject` в `package.json` с клиентскими модулями, которые
   поставляет текущий DSH. Объединённый или переименованный модуль надо поправить
   там же, а за ним — соответствующий импорт в `src/client/**`.
3. Сверьте имена слотов с клиентскими пакетами DSH этой версии
   (`dsh-client-ui-settings`, `dsh-client-ui-sidebar`,
   `dsh-client-ui-model-selection`). Переименованный слот — правка в одну строку в
   `src/client/index.js`; хост-половина от него не зависит.
4. Если изменится `ctx.configEditor`, трогать нужно только `lib/state.js` и
   `lib/catalog-sync.js`. Сохраняйте правило «текущее значение читается внутри
   колбэка правки»: именно оно делает запись безопасной рядом с параллельной
   правкой.
5. Если селектор моделей перестанет писать `data-model-id` или
   `data-provider-id`, бейджам нужен другой способ опознать строку. Не угадывайте
   по видимому тексту: тот же id модели может принадлежать другому провайдеру.
6. Если переименуют токены темы, `src/client/css.js` — единственный файл с
   цветами. Продолжайте использовать токены; жёстко заданные цвета сломают
   светлую тему.
7. Если pi-ai начнёт передавать клиенту OpenAI собственный `fetch`, перехват
   запросов к модели в `lib/model-fallback.js` перестанет совпадать с ними.
   Сверьтесь с таблицей допущений выше, прежде чем править модуль.
8. Прогоните тесты после правки. `test/client-render.test.mjs` монтирует
   страницу на поддельном React и падает, когда меняется форма регистрации;
   `test/gating.test.mjs` падает, когда volatile-путь перестаёт монтировать и
   снимать функцию; `test/model-fallback.test.mjs` падает, когда обёртка перестаёт
   возвращать глобальный `fetch` на место.

## Намеренные не-зависимости

- **Никаких Remote-неймспейсов.** Браузерная таблица Remote собирается внутри
  DSH из его собственных пакетов, поэтому сторонний плагин не может добавить туда
  запись. Вместо этого плагин владеет HTTP-маршрутами и использует `fetch` — так
  же, как `dshmarket`.
- **Никакого `ctx.shell`.** Каталог и баланс читаются обычным `fetch` процесса
  хоста. Плагин не запускает дочерний процесс.
- **Никакой сборки при установке.** `client.js` коммитится. `prepare` не
  используется, поэтому pnpm не просит `allowBuilds` и профилю не нужно
  разрешение на сборку этого пакета.
- **Никакой поддержки `modelOverrides`.** DSH не принимает `modelOverrides`
  рядом с `models`; маршрут, настроенный так, отклоняется с понятной ошибкой, а
  не переписывается молча.

## История совместимости

| Версия плагина | Диапазон DSH | Примечания |
| --- | --- | --- |
| 2.2.1 | `>=0.2.2-rc.3 <0.5.0-0` | диапазон перенесён в верхнеуровневый `engines.dsh`, расширен под DSH 0.4; проверен на DSH 0.4.0-rc.1 |
| 2.2.0 | `>=0.2.2-rc.3 <0.4.0` | маршрут CVC разрешается по `baseURL` (`catalog.provider` — необязательная подсказка), блок онбординга **Подключить CheapVibeCode** и `POST /cvc/onboard` |
| 2.1.0 | `>=0.2.2-rc.3 <0.4.0` | обход доменов с переключателем `features.domainFallback`, `POST /cvc/endpoint` и экспериментальная обёртка `globalThis.fetch` для запросов к модели (`providers.modelFallback`) |
| 2.0.7 | `>=0.2.2-rc.3 <0.4.0` | использует `auth: 'required'` и `PeerScope` от WebServer, сохраняет `requestRejection`; проверен на DSH 0.3.0-rc.1 |
| 2.0.6 | `>=0.2.2-rc.3 <0.4.0` | эксперимент с прямым `connection.admit`; заменён на 2.0.7 после живого ответа Desktop 503 |
| 2.0.5 | `>=0.2.2-rc.3 <0.4.0` | принимает аргумент синхронизируемой конфигурации в браузерном `apply`; проверен на DSH 0.3.0-rc.1 |
| 2.0.0 | `>=0.2.2-rc.3 <0.4.0` | три функции, маршруты под `/cvc`, группированный конфиг |
| 1.0.0 | `>=0.2.2-rc.3 <0.4.0` | только синхронизация каталога, плоский конфиг, маршруты под `/cvc-catalog-sync` |

Приватные `cvc-model-coeff-plugin` 1.0.0 и `cvc-balance-plugin` 1.1.0 были
собраны под линию 0.1.x; их функции перенесены сюда, а репозитории
заархивированы.

До 2.2.1 диапазон объявлялся в `dsh.engines.dsh`, которое DSH игнорирует; в
старых строках указано, что объявляли те выпуски.
