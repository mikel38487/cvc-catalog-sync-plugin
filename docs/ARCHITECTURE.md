# Architecture

This document describes how `cvc-catalog-sync-plugin` 2.0.0 is put together: what
runs on the host, what runs in the browser, where a decision is made, and why the
pieces are split the way they are. It is written for someone who has to change the
plugin, not for the end user: the user-facing text is in [README.md](../README.md).

## One package, two halves, three functions

The plugin is a DSH bundle with a host half and a browser half in one npm package.

- The **host half** is plain ESM (`index.js`, `lib/**`). It is loaded by the DSH
  process, registers HTTP routes on the DSH web server, reads the provider
  configuration and the profile patch, and is the only place that ever sees an
  API key.
- The **browser half** is compiled from `src/client/**` into `client.js`. It
  renders the three surfaces — the settings page, the coefficient badges, the
  balance button and panel — and talks to the host only through the plugin's own
  HTTP routes.
- The **three functions** on top of that split are catalog sync, coefficients and
  balance. They are independent: each one can be off while the others work, and
  the settings page is the switchboard that stays present with all three off.
- A fourth, cross-cutting switch is `features.domainFallback` (on by default). It
  mounts no surface of its own; it decides whether those three functions and the
  experimental model wrapper may use `providers.endpoints` instead of staying on
  the route's current `baseURL`.

The bundle patch `cordis.patch.yml` inserts one row, `cvc-catalog-sync`, with the
four switches on. That row is also the configuration surface: the settings page
edits the same row through `ctx.configEditor`.

## Module map

```text
index.js                     apply(); the Config schema; feature gating;
                             handling of loader/volatile-update
lib/config.js                Config (schemastery), normalizeConfig(v1 + v2),
                             validateConfigInput
lib/providers.js             resolveRoutes(ctx, cfg) -> CVC routes on the
                             llm-pi-ai row; resolveKey(ctx, ref)
lib/cvc-api.js               fetchModels, fetchBalance, fetchLevels; timeouts,
                             error mapping, no key in messages
lib/fallback.js              endpointCandidates, withEndpointFallback,
                             mirrorInstallerUrls; the endpoint report
lib/model-fallback.js        experimental globalThis.fetch wrapper that retries
                             model requests on the next CVC domain
lib/cache.js                 createCatalogCache({ client, ttlMs, now });
                             get / peek / clear
lib/catalog-build.js         buildModels(catalog, levels, options): pure logic
                             ported from 1.0.0
lib/catalog-sync.js          plan and apply: diff, shrink guard, patch write,
                             allowlist, the cvc_catalog tool, the timer
lib/coefficients.js          indexCoefficients(catalog), GET /cvc/coefficients
lib/balance.js               snapshot, spend delta, GET /cvc/balance,
                             the cvc_balance tool
lib/http.js                  JSON helpers, 64 KB body limit, DSH authorization,
                             prefix route registration
lib/state.js                 GET /cvc/state, PUT /cvc/config,
                             POST /cvc/endpoint, lastRun/status
lib/CONTRACT.js              the frozen contract the three feature modules and
                             the client follow (documentation in code)
client.js                    compiled browser bundle (never edited by hand)
src/client/index.js          apply() of the browser half: locale, styles,
                             feature toggles, slot registrations
src/client/store.js          {features, config, status, lastRun, endpoint,
                             lastBalance, lastModelRequest}; initial load from
                             GET /cvc/state; subscribe / refresh / save /
                             setEndpoint / run
src/client/settings.js       the settings page (React): switches, groups,
                             buttons, the endpoint switcher, last-run and
                             last-requests blocks
src/client/config-form.js    pure form model: field paths, defaults, drafts,
                             v1 -> v2 reading, validation
src/client/coefficients.js   DOM observer and the ×N badges
src/client/balance.js        sidebar button and the draggable panel
src/client/panel-pos.js      pure part of the panel: position clamping and the
                             status dot state
src/client/css.js            all styles under the .cvc2- prefix
src/client/i18n.js           en/ru dictionaries of the page and surfaces
tools/build-client.mjs       builds client.js (tsdown + the __ModuleLoader__
                             wrapper)
tools/assert-pack.mjs        checks the contents of the npm tarball
test/*.mjs                   node --test suites
```

## Boot and gating

`apply(ctx, config)` in `index.js` does the following:

1. Reads and validates the row configuration through the `Config` schema.
   Every field is declared `.volatile()`, so DSH applies a changed row through
   `loader/volatile-update` instead of restarting the plugin.
2. Computes the feature set from `features.*` and mounts exactly the functions
   that are on:
   - catalog sync registers its timer, the `cvc_catalog` tool, `POST /cvc/run`
     and the catalog parts of `GET /cvc/state`;
   - coefficients registers `GET /cvc/coefficients` and the shared cache client;
   - balance registers `GET /cvc/balance` and the `cvc_balance` tool.
3. On a volatile update, normalises the new row and remounts the affected
   functions. An unmounted catalog engine cancels its remaining work. Changes
   to `features`, `providers` or `catalog` clear the shared catalog cache.

The host half declares `inject = ['configEditor', 'tools', 'credentials']`, so
Loader waits for those services. The HTTP prefix is registered only when the
web server and a compatible `connection` authorization service are available.
Without them, the host plugin still runs and its enabled tools remain registered.

When HTTP is available, `GET /cvc/state` and `PUT /cvc/config` work even when
all three functions are off, so they can be turned back on. `POST /cvc/run`
exists only with catalog sync on.

"What a disabled function does not do" is a testable contract, not a convention:
`test/gating.test.mjs` asserts that a disabled function registers no route, no
timer and no tool, and that a volatile update mounts and unmounts it.

## Configuration

The schema has five groups. Defaults:

| Group | Field | Default | Meaning |
| --- | --- | --- | --- |
| `features` | `catalogSync` | `true` | catalog sync on |
| | `coefficients` | `true` | badges on |
| | `balance` | `true` | balance on |
| | `domainFallback` | `true` | failover switch: off restricts plugin requests and installer mirrors to the route `baseURL`, and the model wrapper is not installed |
| `providers` | `match` | `['cheapvibecode.ru']` | host names that identify a CVC provider |
| | `entryId` | `'llm-pi-ai'` | patch row that owns the provider routes |
| | `apiKeyEnv` | `'CVC_DEEPSEEK_API_KEY'` | fallback credential name |
| | `baseURL` | `'https://ru.cheapvibecode.ru/v1'` | retained for configuration compatibility; requests use the selected route's `baseURL` |
| | `endpoints` | `['https://ru.cheapvibecode.ru/v1', 'https://cheapvibecode.ru/v1']` | failover order after the route's own `baseURL` |
| | `retries` | `5` | additional attempts, integer `0..10`, so up to `1 + retries` per request |
| | `modelFallback` | `true` | experimental interception of model-request connection failures |
| | `timeoutMs` | `20000` | per-request timeout |
| `catalog` | `provider` | `''` | optional route-name hint; empty means the route is resolved by `baseURL` (`providers.match`) |
| | `autoSync` | `true` | startup run plus interval runs |
| | `intervalHours` | `24` | `0` turns the timer off |
| | `startupDelayMs` | `5000` | pause before the first automatic run |
| | `minModelRatio` | `0.8` | refuse a catalog below this share of the current count |
| | `keepModels` | `[]` | ids kept even when the catalog drops them |
| | `installerUrls` | `/idhw`, `/idhl` | level maps, first reachable wins |
| | `syncAllowlist` | `true` | keep `allowedModels` aligned |
| | `allowlistEntryId` | `'subagent-model-selection-settings'` | row that holds `allowedModels` |
| | `levelsCacheMinutes` | `360` | how long the level map is reused |
| `coefficients` | `refreshMinutes` | `10` | badge re-read interval |
| | `showFast` | `true` | include the fast multiplier in the tooltip |
| `balance` | `refreshSeconds` | `0` | `0` = on demand only; 15 or more = timer while the panel is open |
| | `showDelta` | `true` | show the spend between two readings |

Two behaviours sit in `lib/config.js` rather than in the consumers:

- **Legacy normalisation.** For each field, `normalizeConfig` chooses the explicit
  grouped value, then the flat 1.x value, then the default. Flat `autoSync: false`
  and explicit `keepModels: []` are not replaced by implicit schema defaults.
  `GET /cvc/state` marks the effective row `legacy` if it has flat keys but no
  groups; mixed rows are marked `v2` and use the same precedence.
- **Validation.** `validateConfigInput` checks the values the settings page
  sends and returns field names; `PUT /cvc/config` answers `400` with `fields`
  and does not write. The form validates the obvious cases before sending, but
  the host is the authority.

## Provider resolution

`lib/providers.js` answers one question: which `cheapvibecode.ru` routes exist on
the `llm-pi-ai` row, and how is each one's key named?

`ctx.configEditor.entries()` supplies the live addressable rows. `findProviderRow`
selects the row that actually carries `providers`: an exact `providers.entryId`
row (`llm-pi-ai` by default), a group-prefixed match, or a row whose `name` is
`@deepseek-ai/dsh-llm-pi-ai` (that is row discovery, not provider identity).
When several rows carry `providers`, a non-empty `catalog.provider` hint picks
the row that contains that provider name; otherwise the only row with a CVC
route (`providers.match`) wins. If neither decides, the rows are ambiguous and
no row is selected. Only when no row carries `providers` at all is the empty
declarative `llm-pi-ai` row used — the fresh-profile case onboarding fills.
When there is no row at all, onboarding inserts it through
`configEditor.insert()`; if rows exist but none can be selected, onboarding
answers `409` before any network request or credential write.

Inside that row a CVC route is any HTTPS route whose host is in
`providers.match` or is a subdomain of one of those hosts. `catalog.provider`
is only a **hint by name**, not the primary key:

- a hint that names an existing CVC route picks that route;
- a hint that names an existing route which is not CVC is a `not-cvc` conflict —
  another route is never substituted silently;
- a missing or stale hint (the provider was renamed) with exactly one matching
  CVC route selects that route;
- no matching route is `none`; several matching routes without a hint are
  `ambiguous` and list the candidates in the `409` message.

`resolveCatalogRoute()` implements these rules; `resolveCatalogTarget()` adds
the editability check (`catalogTarget()`). Catalog sync, state/endpoint,
coefficients and the model wrapper use this resolver. The same target supplies
the catalog URL and credential reference and is used to write the models.

`apiKeyFor(route, cfg)` returns the route's own `apiKeyEnv` when it has one and
the global `providers.apiKeyEnv` otherwise. `resolveKey(ctx, ref)` resolves that
name through `ctx.credentials.resolve` and returns the value or an empty string;
the caller turns an empty string into a `no-key` error, so the plugin reports "API
key is not configured for this provider" instead of sending an empty `Bearer`.
Nothing else is accepted: the plugin does not read `.env` or the process
environment itself, that is the credential service's job.

The read-only coefficient path may use another matching CVC route if no exact
target is available: it only fetches `GET /models` for prices, never writes. A
fallback for coefficients never supplies data for a catalog write. The model
request wrapper gets no candidates at all when the route is ambiguous or the
hint names a non-CVC route, so it does not pick a domain on its own. Balance
enumerates CVC routes rather than selecting a catalog write target.

All three functions use this one module. Before 2.0.0 the catalog plugin, the
coefficient plugin and the balance plugin each had their own discovery code, and
a fix in one did not reach the others.

## Shared catalog cache

`lib/cache.js` is a small TTL cache around `fetchModels`, with one instance per
plugin process:

- `get({ force })` returns the cached catalog, or fetches it when the entry is
  missing, older than `ttlMs`, or `force` is set;
- concurrent callers can share an in-flight request for the same target;
- a failed fetch may return the last good snapshot of that target with
  `stale: true`; without a snapshot the error is passed to the caller;
- `refresh()` is `get({ force: true })`; `peek()` reads without fetching.
  `clear()` discards the snapshot and aborts the previous request. Late answers
  from a previous generation cannot be stored or returned as current data;
- `ttlMs` is a number or a function of the current configuration, so the cache
  lifetime follows `coefficients.refreshMinutes` without recreating the cache;
- `now` is injectable, so TTL behaviour is tested without sleeping.

Catalog sync and coefficients read the same cache. That is the point of the
module: one `GET /v1/models` populates both the `models` list written into the
patch and the multiplier map drawn in the picker. A badge refresh that lands
while the cache is fresh costs no catalog request at all.

## HTTP layer

`lib/http.js` owns the transport rules so that every route answers the same way:

| Rule | Answer |
| --- | --- |
| path outside the `/cvc` prefix | `404` |
| route of a disabled function | `404` |
| valid DSH authentication missing | `401` |
| access forbidden by DSH or cross-site request | `403` |
| internal authorization check failure | `503` |
| `PUT` or `POST` without `application/json` | `415` |
| body over 64 KB | `413` |
| target or catalog conflict, or a settings reload during save | `409`; `/cvc/run` includes the run result |
| wrong method on a known path | `405` with an `allow` header |
| malformed JSON in the body | `400` |

Before dispatch, WebServer's `auth: 'required'` admission supplies a `PeerScope`
on DSH 0.3, while `connection.requestRejection` performs the check on 0.2.2.
The web UI uses its existing same-origin DSH session cookie. The prefix is absent
without a compatible authorization contract; enabled agent tools remain
available. The additional cross-site filter also runs before dispatch. `409` on
`/cvc/run` reports a missing or changed target, a catalog guard refusal or
cancellation. Missing credentials and network failures yield `200` with
`ok: false`, in the same result shape as the `cvc_catalog` tool.

Routes are registered as one prefix (`/cvc`) on `ctx.webServer.register`, and the
plugin keeps an internal table of sub-paths. One prefix registration per plugin is
deliberate: two `webServer.register` calls for the same prefix conflict, and with a
private table a disabled function simply removes its own sub-path and answers
`404` without touching the web server. `index.js` does not create a server. Answers carry `cache-control: no-store` and
`x-content-type-options: nosniff`. `lib/http.js` also exposes the JSON helper and
the body reader used by `lib/state.js`.

Rules the HTTP layer and `lib/cvc-api.js` keep everywhere:

- an unset credential is an error about the name (`credential "…" is not
  configured`), never an empty `Bearer`;
- a `401` or `403` from the provider is raised as `CvcApiError` with code
  `unauthorized` and the provider's own message, redacted;
- a network failure, a timeout and a broken JSON body are three different errors
  with three different codes; none of them contains the key.

## Provider API calls

`lib/cvc-api.js` is the only module that talks to the provider:

| Function | Request | Answer |
| --- | --- | --- |
| `fetchModels({ baseURL, key, timeoutMs })` | `GET {baseURL}/models` | the model list, from `{ data: [...] }` or a bare array; rows without a string `id` are dropped |
| `fetchBalance({ baseURL, key, timeoutMs })` | `GET {apiRoot}/v1/balance` | `{ units }` from `token_balance` |
| `fetchLevels({ urls, retries, timeoutMs })` | `GET <installerUrl>`, no key, each URL in turn, then up to `retries` more attempts round-robin | the `reasoningLevels` map, the URL that answered and the attempt count |

The installer is tried in the order of `catalog.installerUrls`, and the first one
that answers with a parseable map wins. With `features.domainFallback` on,
`lib/catalog-sync.js` mirrors every installer path onto each candidate origin
before the call, so a dead `ru` host does not also mean a missing level map. The
order is domain-major and starts with
`endpointCandidates(route.baseURL, providers.endpoints, features.domainFallback)`:
all installer paths on
the domain the route currently uses, then all of them on the next one. After a
manual endpoint switch the working domain is therefore tried first, not the `ru`
one that `installerUrls` happens to list. If nothing answers, the error lists, per
URL, whether it timed out, failed at the network, answered a non-2xx status,
returned an unreadable body, or carried no `reasoningLevels` literal.

`apiRoot(baseURL)` strips a trailing `/v1`, because a route is configured with the
OpenAI-compatible base (`…/v1`) while the balance endpoint lives one level up.
`redact(text, secret)` replaces the key with `***` in every message that can carry
provider text.

Neither function walks the domains itself. `lib/fallback.js` owns that:
`withEndpointFallback({ configuredBaseURL, endpoints, retries, useAlternates, signal, secret, run })`
calls `run(baseURL, attempt)` until it succeeds or the budget of `1 + retries` is
spent, and returns `{ value, report }`. On failure it rethrows the last error with
a non-enumerable `endpointReport` property, so `code` and `status` survive. Only
`network`, `timeout` and HTTP 502/503/504/520–530 are retried; an aborted signal
stops the walk. The report is
`{ configuredBaseURL, usedBaseURL, usedDomain, fallback, attempts: [{baseURL,
domain, ok, code?, status?, error?}] }` and carries no key and no upstream body.

`useAlternates: false` on `withEndpointFallback`, like the third argument of
`endpointCandidates`, keeps only `configuredBaseURL`: the retry budget still
repeats that address, but no other domain is tried and the report's `fallback`
stays false. `mirrorInstallerUrls(urls, endpoints, false)` also adds no origin
from `catalog.installerUrls`; `loadLevels` passes the flag and does not fall back
to `providers.endpoints` or the source URLs when the resulting list is empty.
All call sites pass `features.domainFallback` there. The model wrapper's
candidate list is gated the same way, and `index.js` installs the wrapper only
when both `features.domainFallback` and `providers.modelFallback` are true.

## The route contract

| Method | Path | Body | Answer |
| --- | --- | --- | --- |
| `GET` | `/cvc/state` | — | `{version, features, config, configShape, status, lastRun, patchPath, rowId, endpoint, lastBalance, lastModelRequest, onboarding}` |
| `PUT` | `/cvc/config` | `{config}` | `{ok, config, features, configShape, endpoint, lastBalance, lastModelRequest, onboarding}`, or `400` with `fields` |
| `POST` | `/cvc/endpoint` | `{baseURL}` | `{ok, config, features, endpoint, lastBalance, lastModelRequest, onboarding}`; `400` when the address is not in `providers.endpoints`, `409` when the row or the route is missing or ambiguous |
| `POST` | `/cvc/onboard` | `{apiKey?, provider?, baseURL?, defaultModel?, reasoningEffort?, setDefault?}` | `{ok, provider, baseURL, usedBaseURL, created, models, levelsSource, defaultModel, reasoningEffort, keyStored, warnings}` |
| `POST` | `/cvc/run` | `{action: 'plan' \| 'apply', force?}` | the run result |
| `GET` | `/cvc/coefficients` | — | `{models: [{id, displayName, multiplier, fastMultiplier, contextWindow}], providers, fetchedAt, stale}` |
| `GET` | `/cvc/balance` | — | `{providers: [{provider, displayName, baseURL, apiKeyEnv, keySet, balanceUnits, spentSinceLast, balanceError, usedBaseURL, usedDomain, fallback, attempts, attemptDomains}], fetchedAt}` |
| `GET` | `/cvc/health` | — | `{ok, version}` |

`endpoint` is `{provider, currentBaseURL, endpoints, retries}` and
`currentBaseURL` is read from the profile patch, not from `providers.baseURL`.
`lastBalance` is the snapshot the balance function already took
(`lib/balance.js#lastBalanceSnapshot`) or `null`; reading `/cvc/state` never
spends a balance request. `lastModelRequest` is the report of the last
intercepted model request from `lib/model-fallback.js`, or `null`.
`onboarding` is `{routeConfigured, provider, baseURL, apiKeyRef, keyConfigured,
keySource, keyWritable, candidates, hint}` from `readOnboardingState()`; it
describes the credential reference through `ctx.credentials.describe()` and
never carries the key.

`PUT /cvc/config` writes the plugin row; `POST /cvc/run` writes models and the
allowlist only for `apply`; `POST /cvc/endpoint` writes one `baseURL` of the
resolved CVC route. All three use `ctx.configEditor.edit()`. The profile
override replaces the row config rather than merging with the bundle config.
Saving the defaults removes the override and restores the inherited config.
A successful `PUT` returns the configuration running after Loader reconciliation.
A successful endpoint switch drops the catalog cache, because `cacheFor` keys the
cache on the target's `baseURL` and the next read must go to the new domain.
If the plugin reloads while saving, refresh the settings after `409` to see
what is active; do not assume the write was undone.

## Where each decision is made

| Decision | Module | Why there |
| --- | --- | --- |
| is a function on? | `index.js` | the switch is a plugin-level fact, and mounting is a plugin-level effect |
| which routes are CVC? | `lib/providers.js` | one lookup for three functions; the alternative was three copies |
| how is a model built? | `lib/catalog-build.js` | pure function, fed by catalog + levels + options; testable without DSH |
| is the catalog too small? | `lib/catalog-sync.js` | the guard needs the current list, which only the apply path reads |
| what does a badge say? | `lib/coefficients.js` (host) and `src/client/coefficients.js` (drawing) | the host decides the number, the browser decides the pixel |
| is a balance reading an expense? | `lib/balance.js` | the previous reading is process state, and only the host holds it |
| how does the page look? | `src/client/settings.js` + `css.js` + `i18n.js` | the browser half owns the rendering and the wording |
| how is a fresh profile connected? | `lib/onboarding.js` | one host action validates the key, writes the route, stores the key in credentials and sets the default model |

## Catalog sync

A run is `plan` or `apply`; both build the same candidate list:

1. `lib/cvc-api.js` fetches `{baseURL}/models` with the route's key and the
   installer page (first reachable of `installerUrls`), then extracts the
   `reasoningLevels` literal linearly — no backtracking regular expression on
   downloaded text.
2. `lib/catalog-build.js` turns each catalog row into an `llm-pi-ai` model:
   `name` is the part of `display_name` after ` · `, `contextWindow` is
   `context_window`, `input` gains `image` when the model accepts images,
   the `none` level becomes `off: none`, and `gpt-image*` plus models without
   text output are skipped. `maxTokens` deviates from the installer on
   purpose: `capMaxTokens` limits it to a quarter of `contextWindow`. On DSH
   0.2.2–0.3.0-rc.3 `compaction-basic` reserved the model's `maxTokens` against
   the window when compacting, and a cap equal to the window made switching to
   that model fail; those versions' default compaction settings required a
   `contextWindow − maxTokens` budget of at least 78 020 tokens. DSH
   0.3.0-rc.4 changed the default retention form (`retainTail: false`) and DSH
   0.4 no longer deducts the request output cap from the pressure trigger, so
   the quarter-window cap is kept as a conservative output cap and for the
   earlier supported lines. A field missing from the catalog falls back to the
   current patch entry, then to a default, so a manual edit is not lost — with
   one exception: an inherited `maxTokens` that fails the legacy check (window
   minus value below 78 020) is reduced to a quarter of the window when that
   window is 104 026 tokens or larger, and the run then reports a warning; in a
   smaller window no value helps, so the manual one is left as is.
3. `lib/catalog-sync.js` diffs the candidate list against the current models and
   reports added / removed / changed.
4. The shrink guard refuses an `apply` when the candidate count is below
   `minModelRatio` of the current count, unless `force: true`.
5. `apply` rechecks the target and reads current models under the editor lock.
   The separate `allowedModels` edit, when enabled, also checks the target and
   current model ids under the lock. `force` cannot bypass these checks or allow
   a cancelled run to start a further write. If a conflict prevents an allowlist
   update after the models were saved, the result includes a warning and the
   completed model write remains in effect.
6. Timer runs are the same code path with `apply` and no `force`.

The `cvc_catalog` tool exposes `status`, `plan` and `apply`; `status` answers
from the in-process last-run record and does not touch the network. The tool is
registered only while catalog sync is mounted, so with the function off it is not
in the tool list at all.

Its `timeoutMs` is `TOOL_TIMEOUT_MS` (600 s), not the per-request timeout: DSH
aborts `execute` by this number, so it has to cover the whole failover budget.
With the defaults (`timeoutMs` 20 s, `retries` 5, two domains, two installers) the
worst case is 120 s for the catalog plus 180 s for the level map. The previous
90 s cut the run off before the failover could reach a live domain, and the agent
got a cancellation instead of a result.

## Coefficients

`lib/coefficients.js` indexes the catalog into `{id → multiplier, fastMultiplier,
displayName, contextWindow}` and serves it on `GET /cvc/coefficients`. The answer
also carries the provider ids that own the cached catalog, because the browser
must not decorate a model id that belongs to another provider.

The browser half (`src/client/coefficients.js`) does not replace the model
selector. It watches the document for `[data-model-id]` nodes, reads
`data-provider-id` from the same node, and appends a `<span class="cvc2-badge">`
only when the provider is in the list and the model has a multiplier. Missing
multiplier means no badge — the plugin does not guess a price. The badge is
`pointer-events: none`, so clicks and keyboard selection stay with the selector.
The observer skips mutations inside its own badges, which is what keeps it from
looping; a `requestAnimationFrame` coalesces redraws while the user types in the
model search. Stopping the function disconnects the observer and removes every
badge it drew.

The slot `conversation.input.model.label` stays untouched: it is `single`, it is
already owned by the built-in badge, and a second registration would displace it.

## Balance

`lib/balance.js` reads every CVC route's balance with `GET {apiRoot}/v1/balance`:

- `apiRoot` is the route's `baseURL` with a trailing `/v1` removed, so the
  request goes to the host the route already names;
- `token_balance` becomes `balanceUnits`; `keySet` reports whether the credential
  was found, never the value;
- one provider's failure is recorded in its own `balanceError` and does not stop
  the other providers from answering;
- `spentSinceLast` is the drop between the previous and the current reading and
  lives in the memory of the process, so it is lost on restart;
- the `cvc_balance` tool returns the last snapshot without making a request.
  `fetchedAt` is `null` before the first reading; `balanceUnits` and
  `spentSinceLast` may be `null` when there is no balance reading or no measured
  decrease, respectively. The result schema uses `oneOf` for these fields.

The browser panel draws the cards, the spend line, the status dot and the drag
handling. It stores its position in `localStorage` under `cvc:panel-pos`, not
`cvc-balance:panel-pos` — the old key belonged to the 1.1.0 panel, whose
coordinates can fall outside the viewport.

The `cvc_balance` tool is registered only while the balance function is mounted.
It speaks for the agent side; the panel is the human side. Coefficients register
no tool: the badges are read-only decoration, and there is nothing for a tool to
do.

## The browser half

`src/client/index.js` registers four surfaces:

| Surface | Slot | Always on? |
| --- | --- | --- |
| settings page | `settings.section` (id `cvc`, order 25) | yes |
| settings icon | `settings.section.icon` | yes |
| bundle block | `plugins.bundle.config` (key = package name) | yes |
| balance button and panel | `sidebar.footer.action` (id `cvc-balance`, order 5) | only with `features.balance` |
| coefficient badges | DOM observer, no slot | only with `features.coefficients` |

The page is registered in two seats with the same component: the settings section
and the plugin page block. In the plugin list the block asks for `view: 'summary'`
and renders one line, because the full form does not fit there. The three feature
switches are buttons with `role="switch"` and `aria-checked`, so a screen reader
announces them as on/off controls rather than as buttons.

Status reads left to right as follows. The **last run** block under the buttons
shows the catalog size, the current and next model count, the level source, the
added / removed / changed models, allowlist changes, warnings and the patch path.
The balance dot is `warn` while a refresh is running, `err` when the request
failed and no provider row exists, neutral when no CVC route is configured at all,
`ok` when every provider returned a number, `warn` when only some did, and `err`
when none did.

`store.js` is the single client-side source of truth. It starts with the schema
defaults (three functions and automatic domain fallback on), loads `GET /cvc/state`, publishes changes to
subscribers, and updates itself from the answer of `PUT /cvc/config` and
`POST /cvc/run` without a second round trip. A feature change is detected by a
short key of the three booleans, which is what wakes the toggles that mount and
unmount the balance button and the badge observer. `refresh()` collapses
concurrent calls into one request: the page and the balance button may both ask.
`coefficients()` and `balance()` return `{ok, status, body, error}` instead of
throwing: a `404` from a function that was switched off a moment ago is an
expected answer, not an exception.

All class names live under `.cvc2-`. The prefix is deliberate: 1.0.0 used
`.cvc-sync`, the private plugins used `.cvc-coeff` and `.cvc-panel`, and a plugin
row left over during an upgrade must not inherit the new styles.

## Why not Remote namespaces

The browser-side Remote table is generated when DSH is built, from the host
packages in `@deepseek-ai/dsh-api-remotes`. A third-party plugin cannot add a
namespace to it, so `ctx.remote.<something>` would be `undefined` in the browser.
That is why every function here owns plain HTTP routes and the browser calls them
with `fetch`, the same way `dshmarket` does. The plugin also does not spawn a
process: a permanently installed plugin runs in the ordinary Node process, where
`fetch` is available directly.

## Why a peer dependency on schemastery

The row configuration is validated by a `Config` schema. `@deepseek-ai/schemastery`
is the schema library DSH itself uses, so it is already present in every DSH
installation, and it is declared as an optional peer dependency: the profile takes
it from the DSH package tree, and a missing peer does not break installation. The
alternative — bundling a second copy — would validate with a different instance
than the host and confuse error messages.

## Build

`index.js` and `lib/**` are loaded as they are; there is no build step for the
host half. The browser half is compiled because it is several ESM modules that
must become one `window.__ModuleLoader__.load({ id, factory })` artifact:

- `tools/build-client.mjs` runs `tsdown` over `src/client/index.js`, marks
  `react` and `@deepseek-ai/*` as external, and wraps the result in the loader
  call under the package name;
- the compiled `client.js` is committed, so npm and git installs work without a
  build on the user's machine and without `allowBuilds`;
- CI runs `npm run build` and `git diff --exit-code client.js`, so a change in
  `src/client/**` that was not rebuilt fails the pipeline.

`tsdown` requires Node 22.18 or newer for building; the plugin itself runs on
Node 20 or newer, and the published package contains the compiled file.

## Tests

`npm test` runs `node --test test/*.mjs`. The suites follow the module map, so a
failure names the layer that broke:

| File | Covers |
| --- | --- |
| `config.test.mjs` | schema defaults, v1 -> v2 normalisation, rejected values, defaults matching the schema |
| `providers.test.mjs` | route lookup by `baseURL`, field precedence, no route found |
| `cvc-api.test.mjs` | the provider client: addresses, timeouts, 401/403, broken JSON, the key never appearing in an error |
| `fallback.test.mjs` | candidate order, retryable classification, the attempt budget, abort, the report, no key in it, installer mirrors |
| `model-fallback.test.mjs` | the `globalThis.fetch` wrapper: intercepted paths and hosts, connection errors only, replayable bodies, abort, chaining and removal |
| `http.test.mjs` | the fence, the body limit, 415, 404 for a disabled function |
| `state.test.mjs` | patch layers, reset to defaults, `GET /cvc/state` assembly, the last-run registry |
| `gating.test.mjs` | a disabled function registers nothing; `loader/volatile-update` mounts and unmounts |
| `api.test.mjs` | the HTTP contract through a live `apply()`: state, config, run |
| `catalog-build.test.mjs` | model building: names, context, vision, levels, keepModels, image models |
| `catalog-sync.test.mjs` | plan and apply on a fake `configEditor`, idempotency, the shrink guard, `force`, the allowlist |
| `catalog-tool.test.mjs` | the `cvc_catalog` tool contract |
| `coefficients.test.mjs` | catalog indexing, id matching, multiplier formatting, no multiplier means no badge |
| `balance.test.mjs` | snapshot, the spend delta, a rising balance is not spend, one provider failing |
| `client-store.test.mjs` | initial load, feature changes, save, run |
| `client-render.test.mjs` | the settings page on a fake React |

Shared fakes (React, DOM, `configEditor`) live in `test/helpers/`.

---

# Архитектура

Этот документ описывает устройство `cvc-catalog-sync-plugin` 2.0.0: что
работает на хосте, что в браузере, где принимается каждое решение и почему части
разделены именно так. Он написан для того, кто будет плагин менять, а не для
пользователя: пользовательский текст — в [README.ru.md](../README.ru.md).

## Один пакет, две половины, три функции

Плагин — это бандл DSH: хост-половина и браузерная половина в одном npm-пакете.

- **Хост-половина** — обычный ESM (`index.js`, `lib/**`). Её загружает процесс
  DSH, она регистрирует HTTP-маршруты на веб-сервере DSH, читает конфигурацию
  провайдеров и профильный патч и только она вообще видит ключ API.
- **Браузерная половина** собирается из `src/client/**` в `client.js`. Она
  рисует три поверхности — страницу настроек, бейджи коэффициентов, кнопку и
  панель баланса — и общается с хостом только через собственные HTTP-маршруты
  плагина.
- **Три функции** поверх этого разделения — синхронизация каталога,
  коэффициенты и баланс. Они независимы: каждая может быть выключена, пока
  работают остальные, а страница настроек — это коммутатор, который остаётся на
  месте при всех трёх выключенных.
- Четвёртый, сквозной переключатель — `features.domainFallback` (включён по
  умолчанию). Своей поверхности он не монтирует: он решает, могут ли эти три
  функции и экспериментальная обёртка модели использовать `providers.endpoints`
  вместо текущего `baseURL` маршрута.

Патч бандла `cordis.patch.yml` вставляет одну строку `cvc-catalog-sync` с четырьмя
включёнными переключателями. Эта же строка — поверхность конфигурации: страница
настроек правит её через `ctx.configEditor`.

## Карта модулей

```text
index.js                     apply(); схема Config; гейтинг функций; обработка
                             loader/volatile-update
lib/config.js                Config (schemastery), normalizeConfig(v1 + v2),
                             validateConfigInput
lib/providers.js             resolveRoutes(ctx, cfg) -> маршруты CVC в строке
                             llm-pi-ai; resolveKey(ctx, ref)
lib/cvc-api.js               fetchModels, fetchBalance, fetchLevels; таймауты,
                             ошибки, ключа в сообщениях нет
lib/fallback.js              endpointCandidates, withEndpointFallback,
                             mirrorInstallerUrls; отчёт об обходе доменов
lib/model-fallback.js        экспериментальная обёртка globalThis.fetch:
                             повтор запроса к модели на следующем домене CVC
lib/cache.js                 createCatalogCache({ client, ttlMs, now });
                             get / peek / clear
lib/catalog-build.js         buildModels(catalog, levels, options): чистая
                             логика, перенесённая из 1.0.0
lib/catalog-sync.js          план и применение: дифф, guard, запись патча,
                             allowlist, инструмент cvc_catalog, таймер
lib/coefficients.js          indexCoefficients(catalog), GET /cvc/coefficients
lib/balance.js               снимок, дельта расхода, GET /cvc/balance,
                             инструмент cvc_balance
lib/http.js                  JSON-помощники, лимит тела 64 КБ, same-origin
                             фенс, регистрация prefix-маршрута
lib/state.js                 GET /cvc/state, PUT /cvc/config,
                             POST /cvc/endpoint, lastRun/status
lib/CONTRACT.js              замороженный контракт, которому следуют три
                             модуля функций и клиент (документация в коде)
client.js                    собранный браузерный бандл (руками не правится)
src/client/index.js          apply() браузерной половины: локаль, стили,
                             переключатели функций, регистрации слотов
src/client/store.js          {features, config, status, lastRun, endpoint,
                             lastBalance, lastModelRequest}; начальная загрузка
                             из GET /cvc/state; subscribe / refresh / save /
                             setEndpoint / run
src/client/settings.js       страница настроек (React): переключатели, группы,
                             кнопки, блок смены домена, блоки последнего
                             прогона и последних запросов
src/client/config-form.js    чистая модель формы: пути полей, умолчания,
                             черновики, чтение v1 -> v2, проверка
src/client/coefficients.js   наблюдатель DOM и бейджи ×N
src/client/balance.js        кнопка в сайдбаре и перетаскиваемая панель
src/client/panel-pos.js      чистая часть панели: прижатие позиции и состояние
                             точки
src/client/css.js            все стили под префиксом .cvc2-
src/client/i18n.js           словари en/ru страницы и поверхностей
tools/build-client.mjs       сборка client.js (tsdown + обёртка __ModuleLoader__)
tools/assert-pack.mjs        проверка состава npm-тарбола
test/*.mjs                   наборы node --test
```

## Запуск и гейтинг

`apply(ctx, config)` в `index.js` делает следующее:

1. Читает и проверяет конфигурацию строки через схему `Config`. Каждое поле
   объявлено `.volatile()`, поэтому изменённую строку DSH применяет через
   `loader/volatile-update`, а не перезапуском плагина.
2. Вычисляет набор функций из `features.*` и монтирует ровно те, что включены:
   - синхронизация каталога регистрирует таймер, инструмент `cvc_catalog`,
     `POST /cvc/run` и относящуюся к каталогу часть `GET /cvc/state`;
   - коэффициенты регистрируют `GET /cvc/coefficients` и клиент общего кэша;
   - баланс регистрирует `GET /cvc/balance` и инструмент `cvc_balance`.
3. При volatile-обновлении нормализует новую строку и перемонтирует затронутые
   функции. Снятый движок каталога отменяет оставшуюся работу. При изменении
   `features`, `providers` или `catalog` общий кэш каталога очищается.

Хост-половина объявляет `inject = ['configEditor', 'tools', 'credentials']`,
поэтому Loader ждёт эти сервисы. HTTP-префикс регистрируется только при наличии
веб-сервера и совместимого сервиса авторизации `connection`. Без них плагин
работает на хосте, а включённые инструменты остаются доступны.

Если HTTP доступен, `GET /cvc/state` и `PUT /cvc/config` работают и при всех трёх
выключенных функциях: их можно включить обратно. `POST /cvc/run` существует
только при включённой синхронизации.

«Чего выключенная функция не делает» — это проверяемый контракт, а не
соглашение: `test/gating.test.mjs` утверждает, что выключенная функция не
регистрирует ни маршрута, ни таймера, ни инструмента, и что volatile-обновление
монтирует и снимает её.

## Конфигурация

В схеме пять групп. Умолчания:

| Группа | Поле | Умолчание | Смысл |
| --- | --- | --- | --- |
| `features` | `catalogSync` | `true` | синхронизация каталога включена |
| | `coefficients` | `true` | бейджи включены |
| | `balance` | `true` | баланс включён |
| | `domainFallback` | `true` | переключатель обхода: выключенный ограничивает запросы плагина и зеркала установщика текущим `baseURL` маршрута и не ставит обёртку модели |
| `providers` | `match` | `['cheapvibecode.ru']` | хосты, по которым узнаётся провайдер CVC |
| | `entryId` | `'llm-pi-ai'` | строка патча с маршрутами провайдеров |
| | `apiKeyEnv` | `'CVC_DEEPSEEK_API_KEY'` | запасное имя ключа |
| | `baseURL` | `'https://ru.cheapvibecode.ru/v1'` | сохранён для совместимости конфига; запросы используют `baseURL` выбранного маршрута |
| | `endpoints` | `['https://ru.cheapvibecode.ru/v1', 'https://cheapvibecode.ru/v1']` | порядок обхода после собственного `baseURL` маршрута |
| | `retries` | `5` | дополнительные попытки, целое `0..10`, итого до `1 + retries` на запрос |
| | `modelFallback` | `true` | экспериментальный перехват сетевых сбоев запросов к модели |
| | `timeoutMs` | `20000` | таймаут одного запроса |
| `catalog` | `provider` | `''` | необязательная подсказка по имени маршрута; пусто — маршрут ищется по `baseURL` (`providers.match`) |
| | `autoSync` | `true` | прогон при старте и по интервалу |
| | `intervalHours` | `24` | `0` выключает таймер |
| | `startupDelayMs` | `5000` | пауза перед первым автоматическим прогоном |
| | `minModelRatio` | `0.8` | не принимать каталог меньше этой доли от текущего числа |
| | `keepModels` | `[]` | id, сохраняемые даже при исчезновении из каталога |
| | `installerUrls` | `/idhw`, `/idhl` | карты уровней, побеждает первый доступный |
| | `syncAllowlist` | `true` | держать `allowedModels` в соответствии |
| | `allowlistEntryId` | `'subagent-model-selection-settings'` | строка, где лежит `allowedModels` |
| | `levelsCacheMinutes` | `360` | сколько времени переиспользуется карта уровней |
| `coefficients` | `refreshMinutes` | `10` | период повторного чтения бейджей |
| | `showFast` | `true` | добавлять быстрый множитель в подсказку |
| `balance` | `refreshSeconds` | `0` | `0` — только по запросу; 15 и больше — таймер, пока панель открыта |
| | `showDelta` | `true` | показывать расход между двумя замерами |

Два поведения живут в `lib/config.js`, а не в потребителях:

- **Нормализация старого вида.** Приоритет `normalizeConfig` для каждого поля:
  явное значение в группе, плоское значение 1.x, умолчание. Например, плоское
  `autoSync: false` и явный `keepModels: []` не затираются умолчаниями схемы.
  `GET /cvc/state` помечает действующую строку как `legacy`, если в ней есть
  плоские ключи и нет групп. Смешанная строка помечается `v2`, но приоритет
  значений не меняется.
- **Проверка.** `validateConfigInput` проверяет значения, которые присылает
  страница настроек, и возвращает имена полей; `PUT /cvc/config` отвечает `400`
  с `fields` и ничего не записывает. Форма проверяет очевидные случаи до
  отправки, но истина — на хосте.

## Поиск провайдеров

`lib/providers.js` отвечает на один вопрос: какие маршруты `cheapvibecode.ru`
есть в строке `llm-pi-ai` и как называется ключ каждого?

`ctx.configEditor.entries()` возвращает действующие адресуемые строки.
`findProviderRow` выбирает строку, которая реально несёт `providers`: точный
`providers.entryId` (по умолчанию `llm-pi-ai`), совпадение с префиксом группы
или строку с `name` `@deepseek-ai/dsh-llm-pi-ai` (это поиск строки, а не
определение провайдера). Если строк с `providers` несколько, непустая подсказка
`catalog.provider` выбирает строку, где есть названное имя провайдера; иначе
побеждает единственная строка, где реально есть CVC-маршрут (`providers.match`).
Если не решает ни то ни другое — неоднозначность, и строка не выбирается.
Только когда строк с `providers` нет вовсе, берётся пустая декларативная
строка `llm-pi-ai` — случай чистого профиля, который заполняет онбординг.
Если строки нет совсем, онбординг вставляет её через `configEditor.insert()`;
если строки есть, но выбрать нельзя, онбординг отвечает `409` до сетевого
запроса и до записи ключа.

Внутри строки CVC-маршрутом считается любой HTTPS-маршрут, чей хост входит в
`providers.match` или является поддоменом одного из перечисленных хостов.
`catalog.provider` — только **подсказка по имени**, а не основной ключ:

- подсказка, называющая существующий CVC-маршрут, выбирает его;
- подсказка, называющая существующий маршрут, который не является CVC, — это
  конфликт `not-cvc`: другой маршрут молча не подставляется;
- отсутствующая или устаревшая подсказка (провайдера переименовали) при ровно
  одном подходящем CVC-маршруте выбирает этот маршрут;
- нет подходящего маршрута — `none`; несколько подходящих без подсказки —
  `ambiguous`, и в тексте `409` перечислены кандидаты.

Эти правила реализует `resolveCatalogRoute()`; `resolveCatalogTarget()` добавляет
проверку редактируемости (`catalogTarget()`). Ими пользуются синхронизация
каталога, состояние/переключатель домена, коэффициенты и обёртка модели. Этот же
маршрут задаёт ссылку на ключ, адрес чтения и цель записи моделей.

`apiKeyFor(route, cfg)` возвращает собственный `apiKeyEnv` маршрута, если он
есть, иначе общий `providers.apiKeyEnv`. `resolveKey(ctx, ref)` разрешает это имя
через `ctx.credentials.resolve` и возвращает значение или пустую строку;
вызывающий превращает пустую строку в ошибку `no-key`, поэтому плагин сообщает
«API key is not configured for this provider», а не отправляет пустой `Bearer`.
Другого не принимается: плагин не читает `.env` и переменные окружения сам — это
работа сервиса ключей.

Для чтения коэффициентов можно выбрать другой подходящий маршрут CVC, если
точного нет: это только `GET /models` ради цен, без записи. Запасной маршрут
для коэффициентов не становится источником данных для записи каталога. Обёртка
запросов к модели не получает кандидатов вовсе, если маршрут неоднозначен или
подсказка указывает на не-CVC маршрут: сама она домен не выбирает. Баланс
перечисляет маршруты CVC и не выбирает цель записи каталога.

Все три функции используют этот один модуль. До 2.0.0 у плагина каталога, у
плагина коэффициентов и у плагина баланса был свой код поиска, и исправление в
одном не доходило до остальных.

## Общий кэш каталога

`lib/cache.js` — небольшой TTL-кэш вокруг `fetchModels`, один экземпляр на
процесс плагина:

- `get({ force })` возвращает кэшированный каталог или забирает его, когда
  записи нет, она старше `ttlMs` или передан `force`;
- параллельные вызовы для одного маршрута могут делить уже начатый запрос;
- при ошибке можно вернуть последний успешный снимок того же маршрута с
  `stale: true`; если снимка нет, ошибка передаётся вызывающему;
- `refresh()` — это `get({ force: true })`; `peek()` читает без запроса.
  `clear()` удаляет снимок и отменяет предыдущий запрос. Запоздалый ответ
  старого поколения не записывается в кэш и не выдаётся как актуальный;
- `ttlMs` — число или функция от текущего конфига, поэтому время жизни кэша
  следует за `coefficients.refreshMinutes` без пересоздания кэша;
- `now` инъектируется, поэтому поведение TTL проверяется без сна.

Синхронизация каталога и коэффициенты читают общий кэш для одного маршрута. В этом и смысл
модуля: один `GET /v1/models` наполняет и список `models`, записываемый в патч, и
карту множителей, рисуемую в селекторе. Обновление бейджей, попавшее в свежий
кэш, не стоит ни одного запроса к каталогу.

## HTTP-слой

`lib/http.js` держит правила транспорта, чтобы все маршруты отвечали одинаково:

| Правило | Ответ |
| --- | --- |
| путь вне префикса `/cvc` | `404` |
| маршрут выключенной функции | `404` |
| нет действующей аутентификации DSH | `401` |
| DSH запретил доступ или запрос межсайтовый | `403` |
| внутренняя ошибка проверки доступа | `503` |
| `PUT` или `POST` без `application/json` | `415` |
| тело больше 64 КБ | `413` |
| конфликт маршрута или каталога, либо перезагрузка во время сохранения настроек | `409`; `/cvc/run` включает результат прогона |
| неверный метод на известном пути | `405` с заголовком `allow` |
| битый JSON в теле | `400` |

До вызова обработчика `auth: 'required'` на WebServer предоставляет `PeerScope`
на DSH 0.3, а `connection.requestRejection` выполняет проверку на 0.2.2.
Веб-интерфейс использует обычный cookie сессии в пределах того же origin. Без
совместимого контракта авторизации префикс не регистрируется; включённые
инструменты остаются доступны. Межсайтовые запросы также отбрасываются до
обработчика. `409` на `/cvc/run` означает, что маршрут не найден или изменился,
сработала защита каталога либо прогон отменён. Если нет ключа или произошла
сетевая ошибка, маршрут отвечает `200` с `ok: false` в формате инструмента
`cvc_catalog`.

Маршруты регистрируются одним префиксом (`/cvc`) через `ctx.webServer.register`, и
плагин держит собственную таблицу подпутей. Одна регистрация префикса на плагин
намеренна: две регистрации одного префикса на веб-сервере конфликтуют, а с
собственной таблицей выключенная функция просто убирает свой подпуть и отвечает
`404`, не трогая веб-сервер. Свой сервер `index.js` не создаёт. Ответы несут `cache-control: no-store` и
`x-content-type-options: nosniff`. `lib/http.js` также отдаёт JSON-помощник и
чтение тела, которыми пользуется `lib/state.js`.

Правила, которые соблюдают HTTP-слой и `lib/cvc-api.js` везде:

- незаданный ключ — это ошибка про имя (`credential "…" is not configured`), а не
  пустой `Bearer`;
- `401` или `403` провайдера поднимается как `CvcApiError` с кодом
  `unauthorized` и собственным сообщением провайдера, прошедшим redact;
- сетевая ошибка, таймаут и битое тело JSON — три разные ошибки с тремя разными
  кодами; ни в одной из них нет ключа.

## Запросы к API провайдера

`lib/cvc-api.js` — единственный модуль, который общается с провайдером:

| Функция | Запрос | Ответ |
| --- | --- | --- |
| `fetchModels({ baseURL, key, timeoutMs })` | `GET {baseURL}/models` | список моделей из `{ data: [...] }` или голого массива; строки без строкового `id` отбрасываются |
| `fetchBalance({ baseURL, key, timeoutMs })` | `GET {apiRoot}/v1/balance` | `{ units }` из `token_balance` |
| `fetchLevels({ urls, retries, timeoutMs })` | `GET <адрес установщика>`, без ключа, по очереди, затем до `retries` попыток по кругу | карта `reasoningLevels`, ответивший адрес и число попыток |

Установщик пробуется в порядке `catalog.installerUrls`, и побеждает первый, что
ответил разбираемой картой. При включённом `features.domainFallback` перед
вызовом `lib/catalog-sync.js` зеркалит каждый путь установщика на все
origin-кандидаты, поэтому лежащий `ru`-хост не означает ещё и отсутствие карты
уровней. Порядок идёт по доменам и начинается с
`endpointCandidates(route.baseURL, providers.endpoints, features.domainFallback)`:
сначала все пути
установщика на домене, который маршрут использует сейчас, затем все на следующем.
Поэтому после ручного переключения первым пробуется живой домен, а не `ru`,
который просто перечислен в `installerUrls`. Если не ответил ни один, ошибка
перечисляет по каждому адресу, был ли таймаут, сетевая ошибка, не-2xx статус,
нечитаемое тело или отсутствие литерала `reasoningLevels`.

`apiRoot(baseURL)` снимает хвостовой `/v1`, потому что маршрут настраивается
OpenAI-совместимой базой (`…/v1`), а эндпоинт баланса живёт на уровень выше.
`redact(text, secret)` заменяет ключ на `***` во всех сообщениях, куда может
попасть текст провайдера.

Сами функции домены не обходят — это делает `lib/fallback.js`:
`withEndpointFallback({ configuredBaseURL, endpoints, retries, useAlternates, signal, secret, run })`
вызывает `run(baseURL, attempt)`, пока тот не ответит или не кончится бюджет
`1 + retries`, и возвращает `{ value, report }`. При неудаче пробрасывается
последняя ошибка с неперечислимым свойством `endpointReport`, поэтому её `code` и
`status` сохраняются. Повторяются только `network`, `timeout` и HTTP
502/503/504/520–530; отмена сигнала прекращает обход. Отчёт имеет форму
`{ configuredBaseURL, usedBaseURL, usedDomain, fallback, attempts: [{baseURL,
domain, ok, code?, status?, error?}] }` и не содержит ни ключа, ни тела апстрима.

`useAlternates: false` у `withEndpointFallback` и третий аргумент
`endpointCandidates` оставляют только `configuredBaseURL`: бюджет повторов
по-прежнему повторяет этот адрес, но другой домен не пробуется, а `fallback` в
отчёте остаётся false. `mirrorInstallerUrls(urls, endpoints, false)` тоже не
добавляет origin из `catalog.installerUrls`; `loadLevels` передаёт туда флаг и не
подставляет `providers.endpoints` или исходные URL, если список зеркал пуст.
Все места вызова передают туда `features.domainFallback`. Список кандидатов
обёртки модели ограничен так же, а `index.js` ставит её только когда включены оба
флага — `features.domainFallback` и `providers.modelFallback`.

## Контракт маршрутов

| Метод | Путь | Тело | Ответ |
| --- | --- | --- | --- |
| `GET` | `/cvc/state` | — | `{version, features, config, configShape, status, lastRun, patchPath, rowId, endpoint, lastBalance, lastModelRequest, onboarding}` |
| `PUT` | `/cvc/config` | `{config}` | `{ok, config, features, configShape, endpoint, lastBalance, lastModelRequest, onboarding}` либо `400` с `fields` |
| `POST` | `/cvc/endpoint` | `{baseURL}` | `{ok, config, features, endpoint, lastBalance, lastModelRequest, onboarding}`; `400`, если адреса нет в `providers.endpoints`, `409`, если строки или маршрута нет либо они неоднозначны |
| `POST` | `/cvc/onboard` | `{apiKey?, provider?, baseURL?, defaultModel?, reasoningEffort?, setDefault?}` | `{ok, provider, baseURL, usedBaseURL, created, models, levelsSource, defaultModel, reasoningEffort, keyStored, warnings}` |
| `POST` | `/cvc/run` | `{action: 'plan' \| 'apply', force?}` | результат прогона |
| `GET` | `/cvc/coefficients` | — | `{models: [{id, displayName, multiplier, fastMultiplier, contextWindow}], providers, fetchedAt, stale}` |
| `GET` | `/cvc/balance` | — | `{providers: [{provider, displayName, baseURL, apiKeyEnv, keySet, balanceUnits, spentSinceLast, balanceError, usedBaseURL, usedDomain, fallback, attempts, attemptDomains}], fetchedAt}` |
| `GET` | `/cvc/health` | — | `{ok, version}` |

`endpoint` — это `{provider, currentBaseURL, endpoints, retries}`, и
`currentBaseURL` читается из профильного патча, а не из `providers.baseURL`.
`lastBalance` — уже снятый функцией баланса снимок
(`lib/balance.js#lastBalanceSnapshot`) либо `null`: чтение `/cvc/state` не тратит
запрос баланса. `lastModelRequest` — отчёт о последнем перехваченном запросе к
модели из `lib/model-fallback.js` либо `null`.
`onboarding` — `{routeConfigured, provider, baseURL, apiKeyRef, keyConfigured,
keySource, keyWritable, candidates, hint}` из `readOnboardingState()`: ссылка на
ключ описывается через `ctx.credentials.describe()`, самого ключа в блоке нет.

`PUT /cvc/config` пишет строку плагина; `POST /cvc/run` пишет модели и список
сабагентов только при действии `apply`; `POST /cvc/endpoint` пишет один `baseURL`
разрешённого CVC-маршрута. Все три используют `ctx.configEditor.edit()`.
Переопределение профиля заменяет конфиг строки целиком, а не сливается с
конфигом бандла. Сохранение умолчаний убирает переопределение и возвращает
унаследованный конфиг. Успешный `PUT` сообщает фактически применённый конфиг
после обновления Loader. Успешное переключение домена сбрасывает кэш каталога:
`cacheFor` хранит его по `baseURL` цели, и следующее чтение обязано уйти на новый
адрес. Если DSH перезагрузил плагин во время сохранения,
после `409` перечитайте настройки: не считайте уже выполненную запись отменённой.

## Где принимается какое решение

| Решение | Модуль | Почему там |
| --- | --- | --- |
| включена ли функция? | `index.js` | переключатель — факт уровня плагина, а монтирование — эффект уровня плагина |
| какие маршруты CVC? | `lib/providers.js` | один поиск на три функции; альтернатива — три копии |
| как строится модель? | `lib/catalog-build.js` | чистая функция от каталога, уровней и настроек; проверяется без DSH |
| не слишком ли мал каталог? | `lib/catalog-sync.js` | guard нуждается в текущем списке, а его читает только путь применения |
| что говорит бейдж? | `lib/coefficients.js` (хост) и `src/client/coefficients.js` (рисование) | хост решает, что за число, браузер — как это выглядит |
| расход ли это? | `lib/balance.js` | прошлый замер — состояние процесса, и держит его только хост |
| как выглядит страница? | `src/client/settings.js` + `css.js` + `i18n.js` | рендеринг и формулировки принадлежат браузерной половине |
| как подключается чистый профиль? | `lib/onboarding.js` | одно хост-действие проверяет ключ, пишет маршрут, сохраняет ключ в credentials и выбирает модель по умолчанию |

## Синхронизация каталога

Прогон бывает `plan` или `apply`; оба собирают один и тот же список-кандидат:

1. `lib/cvc-api.js` забирает `{baseURL}/models` ключом маршрута и страницу
   установщика (первый доступный из `installerUrls`), затем извлекает литерал
   `reasoningLevels` линейно — без возвратной регулярки на скачанном тексте.
2. `lib/catalog-build.js` превращает каждую строку каталога в модель
   `llm-pi-ai`: `name` — часть `display_name` после ` · `, `contextWindow` —
   `context_window`, `input` получает `image`, когда модель принимает
   картинки, уровень `none` становится `off: none`, а `gpt-image*` и модели
   без текстового вывода пропускаются. `maxTokens` сознательно отличается от
   установщика: `capMaxTokens` ограничивает его четвертью `contextWindow`.
   В DSH 0.2.2–0.3.0-rc.3 `compaction-basic` вычитал `maxTokens` модели из окна
   при сжатии, и лимит, равный окну, не давал переключиться на эту модель;
   настройки сжатия тех версий по умолчанию требовали бюджета
   `contextWindow − maxTokens` не меньше 78 020 токенов. В DSH 0.3.0-rc.4
   изменилась форма хвоста по умолчанию (`retainTail: false`), а DSH 0.4 больше
   не вычитает лимит вывода запроса из порога давления, поэтому ограничение
   четвертью окна оставлено как консервативный лимит вывода и для ранних
   поддерживаемых линий. Поле, которого нет в каталоге, берётся из текущей
   записи патча, затем из умолчания, поэтому ручная правка не теряется — с
   одним исключением: унаследованный `maxTokens`, не прошедший legacy-проверку
   (окно минус значение меньше 78 020), урезается до четверти окна, если окно
   не меньше 104 026 токенов, и прогон об этом предупреждает; в меньшем окне не
   поможет ни одно значение, поэтому ручное остаётся как есть.
3. `lib/catalog-sync.js` сравнивает список-кандидат с текущими моделями и
   сообщает добавленные, удалённые и изменённые.
4. Guard от усыхания отклоняет `apply`, если число кандидатов ниже
   `minModelRatio` от текущего числа, кроме случая `force: true`.
5. `apply` повторно проверяет маршрут и читает текущий список моделей под
   блокировкой редактора. Если включён `syncAllowlist`, отдельная правка
   `allowedModels` тоже проверяет маршрут и текущие id моделей под блокировкой.
   `force` не обходит эти проверки и не даёт отменённому прогону начать
   следующую запись. Если конфликт блокирует правку списка после сохранения
   моделей, результат содержит предупреждение, а запись моделей остаётся в силе.
6. Прогоны по таймеру — тот же путь с `apply` и без `force`.

Инструмент `cvc_catalog` открывает `status`, `plan` и `apply`; `status` отвечает
по записи о последнем прогоне в процессе и сети не касается. Инструмент
регистрируется только пока синхронизация каталога смонтирована: при выключенной
функции его нет в списке инструментов вовсе.

Его `timeoutMs` — это `TOOL_TIMEOUT_MS` (600 с), а не таймаут одного запроса: DSH
обрывает `execute` по этому числу, поэтому оно обязано покрывать весь бюджет
фолбэка. С умолчаниями (`timeoutMs` 20 с, `retries` 5, два домена, два
установщика) худший случай — 120 с на каталог плюс 180 с на карту уровней.
Прежние 90 с обрывали прогон раньше, чем фолбэк доходил до живого домена, и агент
получал отмену вместо результата.

## Коэффициенты

`lib/coefficients.js` индексирует каталог в `{id → multiplier, fastMultiplier,
displayName, contextWindow}` и отдаёт это на `GET /cvc/coefficients`. Ответ
несёт ещё и id провайдеров, которым принадлежит кэшированный каталог, потому что
браузер не должен украшать id модели чужого провайдера.

Браузерная половина (`src/client/coefficients.js`) не заменяет селектор модели.
Она наблюдает документ за узлами `[data-model-id]`, читает `data-provider-id` из
того же узла и дописывает `<span class="cvc2-badge">`, только когда провайдер
есть в списке и у модели есть множитель. Нет множителя — нет бейджа: цену
плагин не угадывает. Бейдж с `pointer-events: none`, поэтому клики и выбор с
клавиатуры остаются у селектора. Наблюдатель пропускает мутации внутри своих
бейджей — это и не даёт ему зациклиться; `requestAnimationFrame` схлопывает
перерисовки, пока пользователь печатает в поиске моделей. Остановка функции
отключает наблюдателя и снимает все нарисованные бейджи.

Слот `conversation.input.model.label` не трогается: он `single`, его уже держит
штатный бейдж, и вторая регистрация вытеснила бы его.

## Баланс

`lib/balance.js` читает баланс каждого маршрута CVC через
`GET {apiRoot}/v1/balance`:

- `apiRoot` — это `baseURL` маршрута без хвостового `/v1`, поэтому запрос идёт
  на тот хост, который маршрут уже называет;
- `token_balance` становится `balanceUnits`; `keySet` сообщает, найден ли ключ,
  а не его значение;
- отказ одного провайдера записывается в его собственный `balanceError` и не
  мешает остальным ответить;
- `spentSinceLast` — падение между прошлым и текущим замером, и живёт он в
  памяти процесса, поэтому теряется при перезапуске;
- инструмент `cvc_balance` возвращает последний снимок без нового запроса.
  До первого замера `fetchedAt` равно `null`. `balanceUnits` и `spentSinceLast`
  могут быть `null`, если баланс не прочитан или его уменьшение не зафиксировано
  соответственно. Схема результата описывает это через `oneOf`.

Панель в браузере рисует карточки, строку расхода, точку состояния и
перетаскивание. Позицию она хранит в `localStorage` под ключом `cvc:panel-pos`, а
не `cvc-balance:panel-pos`: старый ключ принадлежал панели 1.1.0, и её
координаты могут оказаться за пределами окна.

Инструмент `cvc_balance` регистрируется только пока функция баланса
смонтирована. Он говорит за сторону агента; панель — сторона человека.
Коэффициенты инструмента не регистрируют: бейджи — только чтение, и делать
инструменту нечего.

## Браузерная половина

`src/client/index.js` регистрирует четыре поверхности:

| Поверхность | Слот | Всегда включена? |
| --- | --- | --- |
| страница настроек | `settings.section` (id `cvc`, order 25) | да |
| значок настроек | `settings.section.icon` | да |
| блок бандла | `plugins.bundle.config` (ключ — имя пакета) | да |
| кнопка и панель баланса | `sidebar.footer.action` (id `cvc-balance`, order 5) | только при `features.balance` |
| бейджи коэффициентов | наблюдатель DOM, без слота | только при `features.coefficients` |

Страница регистрируется в двух местах одним компонентом: секцией настроек и
блоком на странице плагина. В списке плагинов блок просит `view: 'summary'` и
рисует одну строку, потому что полная форма там не помещается. Четыре переключателя
функций — кнопки с `role="switch"` и `aria-checked`, поэтому экранный диктор
объявляет их переключателями вкл/выкл, а не кнопками.

Состояние читается слева направо так. Блок **последнего прогона** под кнопками
показывает размер каталога, текущее и будущее число моделей, источник уровней,
добавленные, удалённые и изменённые модели, правки списка сабагентов,
предупреждения и путь патча. Точка баланса: `warn`, пока идёт обновление;
`err`, когда запрос упал и строк провайдеров нет; нейтральная, когда маршрут CVC
не настроен вовсе; `ok`, когда все провайдеры вернули число; `warn`, когда только
часть; `err`, когда ни один.

`store.js` — единственный источник истины на клиенте. Он стартует с умолчаний
схемы (три функции и автоматический фолбэк включены), загружает `GET /cvc/state`, публикует
изменения подписчикам и обновляется из ответа `PUT /cvc/config` и
`POST /cvc/run` без второго запроса. Смену набора функций он замечает по
короткому ключу из трёх булевых значений — это и будит переключатели, которые
монтируют и снимают кнопку баланса и наблюдатель бейджей. `refresh()`
схлопывает параллельные вызовы в один запрос: страница и кнопка баланса могут
спросить одновременно. `coefficients()` и `balance()` возвращают
`{ok, status, body, error}` вместо выброса: `404` от функции, выключенной
мгновение назад, — ожидаемый ответ, а не исключение.

Все имена классов живут под `.cvc2-`. Префикс намеренный: 1.0.0 использовал
`.cvc-sync`, приватные плагины — `.cvc-coeff` и `.cvc-panel`, и оставшаяся при
обновлении строка плагина не должна унаследовать новые стили.

## Почему не Remote-неймспейсы

Таблица Remote на стороне браузера генерируется при сборке DSH из хост-пакетов
в `@deepseek-ai/dsh-api-remotes`. Сторонний плагин не может добавить в неё свой
неймспейс, поэтому `ctx.remote.<что-то>` в браузере был бы `undefined`. Именно
поэтому каждая функция здесь владеет обычными HTTP-маршрутами, а браузер
вызывает их через `fetch` — так же, как `dshmarket`. Плагин не запускает и
дочерний процесс: постоянно установленный плагин выполняется в обычном
Node-процессе, где `fetch` доступен напрямую.

## Почему schemastery — peer-зависимость

Конфигурацию строки проверяет схема `Config`. `@deepseek-ai/schemastery` — та
самая библиотека схем, которую использует сам DSH, поэтому она уже есть в любой
установке DSH, и объявлена она необязательной peer-зависимостью: профиль берёт её
из дерева пакетов DSH, а отсутствие peer не ломает установку. Альтернатива —
вложить вторую копию — проверяла бы другой копией, чем хост, и путала бы
сообщения об ошибках.

## Сборка

`index.js` и `lib/**` загружаются как есть; шага сборки у хост-половины нет.
Браузерная половина собирается, потому что это несколько ESM-модулей, которые
должны стать одним артефактом `window.__ModuleLoader__.load({ id, factory })`:

- `tools/build-client.mjs` прогоняет `tsdown` по `src/client/index.js`, помечает
  `react` и `@deepseek-ai/*` внешними и заворачивает результат в вызов
  загрузчика под именем пакета;
- собранный `client.js` коммитится, поэтому установка из npm и из git работает
  без сборки на машине пользователя и без `allowBuilds`;
- CI выполняет `npm run build` и `git diff --exit-code client.js`, поэтому
  изменение в `src/client/**`, которое не пересобрали, валит пайплайн.

`tsdown` требует Node 22.18 или новее для сборки; сам плагин работает на Node 20
или новее, а опубликованный пакет содержит собранный файл.

## Тесты

`npm test` запускает `node --test test/*.mjs`. Наборы идут по карте модулей,
поэтому падение называет слой, который сломался:

| Файл | Что покрывает |
| --- | --- |
| `config.test.mjs` | умолчания схемы, нормализацию v1 -> v2, отказ невалидных значений, совпадение умолчаний со схемой |
| `providers.test.mjs` | поиск маршрутов по `baseURL`, приоритет полей, отсутствие маршрута |
| `cvc-api.test.mjs` | клиент провайдера: адреса, таймауты, 401/403, битый JSON, отсутствие ключа в тексте ошибки |
| `fallback.test.mjs` | порядок кандидатов, классификация повторяемых ошибок, бюджет попыток, отмена, отчёт, отсутствие ключа в нём, зеркала установщиков |
| `model-fallback.test.mjs` | обёртка `globalThis.fetch`: перехватываемые пути и хосты, только ошибки подключения, переотправляемые тела, отмена, chaining и снятие |
| `http.test.mjs` | фенс, лимит тела, 415, 404 при выключенной функции |
| `state.test.mjs` | слои патча, сброс к умолчаниям, сборку `GET /cvc/state`, реестр последнего прогона |
| `gating.test.mjs` | выключенная функция не регистрирует ничего; `loader/volatile-update` монтирует и снимает |
| `api.test.mjs` | HTTP-контракт на живом `apply()`: state, config, run |
| `catalog-build.test.mjs` | сборку моделей: имена, контекст, зрение, уровни, keepModels, image-модели |
| `catalog-sync.test.mjs` | план и применение на поддельном `configEditor`, идемпотентность, guard, `force`, allowlist |
| `catalog-tool.test.mjs` | контракт инструмента `cvc_catalog` |
| `coefficients.test.mjs` | индексацию каталога, сопоставление id, форматирование множителя, отсутствие множителя — нет бейджа |
| `balance.test.mjs` | снимок, дельту расхода, рост баланса — не расход, отказ одного провайдера |
| `client-store.test.mjs` | начальную загрузку, смену функций, сохранение, прогон |
| `client-render.test.mjs` | страницу настроек на поддельном React |

Общие подделки (React, DOM, `configEditor`) лежат в `test/helpers/`.
