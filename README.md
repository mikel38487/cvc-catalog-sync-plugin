# CVC catalog, coefficients and balance

[![CI](https://github.com/mikel38487/cvc-catalog-sync-plugin/actions/workflows/ci.yml/badge.svg)](https://github.com/mikel38487/cvc-catalog-sync-plugin/actions/workflows/ci.yml)
[![CodeQL](https://github.com/mikel38487/cvc-catalog-sync-plugin/actions/workflows/codeql.yml/badge.svg)](https://github.com/mikel38487/cvc-catalog-sync-plugin/actions/workflows/codeql.yml)
[![downloads](https://img.shields.io/npm/dm/cvc-catalog-sync-plugin)](https://www.npmjs.com/package/cvc-catalog-sync-plugin)
[![npm](https://img.shields.io/npm/v/cvc-catalog-sync-plugin.svg)](https://www.npmjs.com/package/cvc-catalog-sync-plugin)
[![GitHub stars](https://img.shields.io/github/stars/mikel38487/cvc-catalog-sync-plugin?style=flat&label=stars)](https://github.com/mikel38487/cvc-catalog-sync-plugin/stargazers)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

One plugin for a CheapVibeCode route in a DSH profile:

1. **Catalog sync** keeps `llm-pi-ai.providers.<provider>.models` and the subagent
   model allowlist in step with `GET /v1/models` and with the reasoning levels
   published by the official CheapVibeCode installer.
2. **Coefficients** put the price multiplier (`×0.1` … `×10`) beside every model
   of that provider in the model picker.
3. **Balance** adds a sidebar button and a panel with the remaining balance and
   the spend since the previous reading.
4. **Automatic domain fallback** (on by default) retries a failed request on the
   next domain from `providers.endpoints`; switching it off keeps every request
   on the route's current `baseURL`.

Each function has its own switch in the settings page. A switched-off
function leaves nothing behind: no route, no timer, no tool, no UI element.
Version 2.0.0 replaces two earlier plugins (`cvc-model-coeff-plugin` and
`cvc-balance-plugin`) and absorbs their features into this package, so one
plugin row in the profile patch is enough.

## Screenshots

![CVC plugin at a glance: settings, model picker with coefficient badges, and balance panel](docs/screenshots/overview.en.png)

Real DSH 0.3.0-rc.2 interface, 16 December 2026. **1** — **Settings → CVC** (the same
form is on the bundle page): four switches and one-click domain buttons. **2** —
model picker: the price multiplier is shown beside every CheapVibeCode model. **3** —
balance panel: remaining units, the domain that answered, and the attempt count.

When the first domain does not answer, the request continues on the next one; the
settings page and the panel name the domain that actually answered, mark the fallback
and show how many attempts it took:

![Fallback marked in the Last requests block](docs/screenshots/fallback.png)

Full-size screens: [settings](docs/screenshots/settings.png),
[model picker](docs/screenshots/model-picker.png), [balance](docs/screenshots/balance.png),
[fallback](docs/screenshots/fallback.png).

## Requirements

- DeepSeek Harness `>=0.2.2-rc.3 <0.5.0-0`;
- Node.js 20 or newer;
- a provider route in `llm-pi-ai` whose `baseURL` points at a
  `cheapvibecode.ru` host (default `https://ru.cheapvibecode.ru/v1`), with its
  credential named by `apiKeyEnv` (default `CVC_DEEPSEEK_API_KEY`).

If there is no such route, the catalog and the balance have nobody to read:
plan and apply report that no route was found, and the balance panel says so.
The settings page itself still works, because it is also the switchboard.

The plugin can create that route itself: open **Settings → CVC** and use the
**Connect CheapVibeCode** block (see [Onboarding](#onboarding)). The route is
found by its `baseURL` host (`providers.match`), not by its name: a renamed
provider keeps working, and `catalog.provider` is only a hint.

## Install

Ask the DSH agent to install the bundle from npm:

```text
install the npm bundle cvc-catalog-sync-plugin
```

By hand: add `"cvc-catalog-sync-plugin": "^2.0.0"` to the dependencies of
`~/.dsh/profiles/<profile>/package.json`, add the package name to
`dsh.profile.bundles`, and let the profile install it. The bundle ships a
compiled `client.js`, so nothing is built during installation and no
`allowBuilds` permission is needed. For a local checkout use
`"cvc-catalog-sync-plugin": "link:<absolute path>"` instead.

The package keeps the name `cvc-catalog-sync-plugin` and the composition row id
`cvc-catalog-sync`, so the profile does not need to be rewritten for the
upgrade. See [docs/UPGRADING.md](docs/UPGRADING.md) for the steps that do
change.

## Where the settings are

The same form appears in two places:

- **Settings → CVC** — a section of the settings navigation with its own icon
  (`settings.section` + `settings.section.icon`, id `cvc`, order 25);
- **Plugins → CVC catalog sync → bundle page** — a configuration block between
  the bundle description and its component rows (`plugins.bundle.config`, keyed
  by the package name). In the collapsed list the block renders as a one-line
  summary.

The **Features** group at the top has three function switches and the
cross-cutting **Automatic domain fallback** switch (on by default). Then comes
the **CheapVibeCode domain** block with one button per configured endpoint and
the parameter groups: **Catalog**, **Coefficients**, **Balance**, **Domains and
fallback** and **Advanced**. The function switches decide whether the matching
groups have any effect; **Domains and fallback** holds the failover list, the
attempt budget and the experimental model-request interception. Automatic domain
fallback decides whether `providers.endpoints` may be used at all: when it is
off, plugin requests and the installer-level maps stay on the current `baseURL`
of the route, and the model wrapper is not installed. `providers.retries` still
applies to that address. The **Advanced** group holds the provider lookup
(`providers.*`) and the level cache, and stays visible with every function off,
because it configures the lookup all three share.

| Switch | What it controls |
|---|---|
| Catalog sync | startup and timer runs, the `cvc_catalog` tool, `POST /cvc/run` and what the check and apply buttons can do |
| Coefficients | `GET /cvc/coefficients` and the badges in the model picker |
| Balance | `GET /cvc/balance`, the `cvc_balance` tool, the sidebar button and the panel |
| Automatic domain fallback | whether `providers.endpoints` are tried; off means only the route's current `baseURL` is used, and the experimental model wrapper is not installed |

With the [HTTP routes](#http-contract) available, the settings page and
`GET /cvc/state` work even when all three functions are off, because the page
is where you turn them back on. The check and apply buttons stay on the page
when catalog sync is off, but the run route behind them answers `404`.

`PUT /cvc/config` writes through the DSH editor and returns the configuration
actually running after DSH applies it. Fields are volatile, so DSH can update
the row without restarting the plugin. Turning a function off unmounts it;
turning it on mounts it again.

The three function switches are named **Catalog sync**, **Model coefficients** and
**Balance**; the fourth is **Automatic domain fallback**. The settings page spells
out what a switched-off function leaves behind: its route answers `404`, its
timer is not created, its interface element disappears. For automatic fallback it
says that requests keep to the current domain. The page itself always stays,
because it is the switch.

Buttons:

| Button | Effect |
|---|---|
| **Save** | Validates the form and writes the row config through `configEditor.edit()`. A configuration equal to the defaults removes the override, so the inherited configuration takes effect. |
| **Check catalog** | Fetches the catalog and the level map, shows the diff, writes nothing. |
| **Apply catalog** | Same fetch, then writes the models and the subagent allowlist. Asks for confirmation first. |
| **Reset** | Puts the defaults into the form; press Save to remove the override. |

Check and apply use the **saved** settings, so press Save first; the page marks
unsaved changes. Below the buttons the page shows the last run: catalog,
current and next model counts, the level source, added, removed and changed
models, allowlist changes, warnings and the patch path. Under it, **Last
requests** lists the domain that answered the catalog, the balance and the last
intercepted model request; a row without data says so instead of showing the
configured domain as if it had worked.

## Onboarding

The **Connect CheapVibeCode** block at the top of **Settings → CVC** sets up the
route from scratch. It is shown while the profile has no CVC route (no enabled
`llm-pi-ai` route whose `baseURL` matches `providers.match`) or the route has no
configured key; once both are in place it collapses into a one-line status.

1. Paste the API key from the CheapVibeCode account. The field is a password
   input; the key is sent to the host in the `POST /cvc/onboard` body and is
   never returned, logged or written into the profile patch.
2. Optional: the new route key (default `cheapvibecode`, lowercase letters,
   digits and hyphens), the domain (one of `providers.endpoints`) and the
   default model id (empty picks `gpt-5.6-terra` if the catalog has it, else
   the first text model).
3. Press **Connect CheapVibeCode**. The host checks the key with
   `GET {baseURL}/models`, fetches the installer's reasoning levels, builds the
   models with the same rules as catalog sync, stores the key through
   `ctx.credentials.set()` and writes the provider profile — `displayName`,
   `apiKeyEnv`, `api: openai-completions`, `baseURL`, `compat` and `models` —
   through `ctx.configEditor.edit()`. If the profile has no `llm-pi-ai` row at
   all, it is inserted as a whole.
4. When the checkbox is on (the default), the chosen model is written into
   `agent-default-model` through `ctx.agentDefaultModel.saveSelection()` (or
   the row itself when the service is absent), with the installer's preferred
   reasoning level (`high`, then `max`). With `syncAllowlist` on, the subagent
   `allowedModels` list is aligned to the new catalog as well.

A route that already matches `providers.match` is reused — whatever its key is,
and with its custom fields (`displayName`, `baseURL`, `api`, `compat`, headers)
left intact; only `models` are refreshed. The lookup uses the `baseURL` host,
not the name: a stale `catalog.provider` hint or a renamed provider is fine.
Several CVC routes without a hint, or a hint naming an existing non-CVC route,
answer `409` instead of guessing. A key that is already configured (environment
or credential store) can be used by leaving the field empty. If the credential
store rejects the key, the profile is not touched.

The same action is `POST /cvc/onboard` with `{apiKey?, provider?, baseURL?,
defaultModel?, reasoningEffort?, setDefault?}`; the answer is `{ok, provider,
baseURL, usedBaseURL, created, models, levelsSource, defaultModel,
reasoningEffort, keyStored, warnings}`. `usedBaseURL` is the domain that
actually answered the key check when automatic fallback was in play; the route
keeps the requested `baseURL`.

## Configuration

Override the row in the profile patch by id `cvc-catalog-sync` — or use the
settings page, which writes the same row. Only the fields you want to change
need to be present:

```yaml
- id: cvc-catalog-sync
  name: 'cvc-catalog-sync-plugin'
  config:
    features:
      catalogSync: true
      coefficients: true
      balance: true
      domainFallback: true              # retry on providers.endpoints; false keeps the current domain
    providers:
      match: ['cheapvibecode.ru']       # host names that identify the provider
      entryId: llm-pi-ai                # patch row that owns the provider routes
      apiKeyEnv: CVC_DEEPSEEK_API_KEY   # fallback credential name, never the value
      baseURL: https://ru.cheapvibecode.ru/v1   # kept for compatibility; requests use the route
      endpoints:                        # failover order for every plugin request
        - https://ru.cheapvibecode.ru/v1
        - https://cheapvibecode.ru/v1
      retries: 5                        # additional attempts, so up to 1 + retries
      modelFallback: true               # experimental: retry model requests on the next domain
      timeoutMs: 20000
    catalog:
      provider: ''                      # optional route-name hint; empty = find the route by baseURL
      autoSync: true                    # startup run plus interval runs
      intervalHours: 24                 # 0 turns the timer off; below a minute is raised
      startupDelayMs: 5000
      minModelRatio: 0.8                # refuse a smaller catalog
      keepModels: []                    # ids kept even when the catalog drops them
      installerUrls:                    # reasoning-level maps, first reachable wins
        - https://ru.cheapvibecode.ru/idhw
        - https://ru.cheapvibecode.ru/idhl
      syncAllowlist: true
      allowlistEntryId: subagent-model-selection-settings
      levelsCacheMinutes: 360
    coefficients:
      refreshMinutes: 10
      showFast: true
    balance:
      refreshSeconds: 0                 # 0 means refresh on demand only; minimum 15
      showDelta: true
```

The defaults are the same as in the table in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md); a value written to the patch
overrides them, and removing the field restores the default.

A configuration written for version 1.x still loads: the flat keys (`entryId`,
`provider`, `baseURL`, `apiKeyEnv`, `installerUrls`, `autoSync`,
`intervalHours`, `startupDelayMs`, `minModelRatio`, `keepModels`,
`syncAllowlist`, `allowlistEntryId`, `levelsCacheMinutes`, `timeoutMs`) are
accepted as deprecated fields. Precedence is per field: an explicit grouped
value wins, then the corresponding flat 1.x value, then the default. For
example, flat `autoSync: false` stays off unless `catalog.autoSync` is set.
`GET /cvc/state` reports `configShape: legacy` when the effective configuration
uses only flat 1.x keys; the settings page suggests converting to grouped keys.

## The catalog

The CVC catalog (`GET /v1/models`) changes often and does **not** carry
reasoning levels: only a boolean `supports_reasoning`. The levels live as a
`const reasoningLevels = {...}` literal inside the official installers (`/idhw`
for PowerShell, `/idhl` for bash). DSH's built-in "get models" action neither
saves anything nor returns levels, so a catalog refresh otherwise means
hand-editing `~/.dsh/profiles/<profile>/cordis.patch.yml`.

What a run does:

1. On activation, after `startupDelayMs`, and every `intervalHours` (when
   `autoSync` is on) it fetches `{baseURL}/models` with the route's credential
   and the installer's `reasoningLevels` map.
2. It builds `llm-pi-ai.providers.<provider>.models` by the installer's own
   rules: `name` is `display_name` after ` · `, `contextWindow` is
   `context_window`, `input` gains `image` when the model accepts it, the
   `none` level becomes `off: none`, and `gpt-image*` and models without text
   output are skipped. One rule deliberately differs from the installer:
   `maxTokens` is `min(max_output_tokens, contextWindow / 4)`. DSH treats a
   model's `maxTokens` as the default request cap. On DSH 0.2.2–0.3.0-rc.3
   `compaction-basic` also reserved it against the context window, so a cap
   equal to the window (for example a model whose advertised output is as large
   as its context) made every mid-session switch to that model fail with
   `MODEL_SWITCH_COMPACTION_FAILED`; with those versions' default compaction
   settings a model could be switched to when `contextWindow − maxTokens` was
   at least 78 020 tokens. DSH 0.3.0-rc.4 changed the default retention form
   (`retainTail: false`) and DSH 0.4 no longer deducts the request output cap
   from the pressure trigger, so the quarter-window cap is kept as a
   conservative output cap and for the earlier supported lines. A manual
   `maxTokens` inherited from the patch while the catalog is silent is kept as
   long as the legacy check accepts it. One that fails the legacy check is
   reduced to a quarter of the window when the window is 104 026 tokens or
   larger, and the run then reports a warning; in a smaller window no value
   helps, so the manual one is left as is.
3. It writes the result through `ctx.configEditor.edit()`, which preserves the
   rest of the patch file, its comments and other plugins' rows, and applies the
   change through `dsh-hmr` without restarting DSH.
4. With `syncAllowlist` on, `subagent-model-selection-settings.allowedModels`
   is pruned and extended to the same model ids; entries of other providers are
   left alone.

It writes only when the catalog or the allowlist actually changed. A response
below `minModelRatio` of the current model count is refused, so a partial or
empty catalog cannot wipe a working list.

### The cvc_catalog tool

| Action | Effect |
|---|---|
| `status` | Last run in this process; no network |
| `plan` | Fetch, build, return the diff, write nothing |
| `apply` | Fetch and write (refused by the size guard or by a stale catalog unless `force: true`) |

Both actions need an enabled CVC route in the addressable row selected by
`providers.entryId`. The route is resolved by `baseURL`: `providers.match`
hosts identify CheapVibeCode, and `catalog.provider` is only a name hint — if
the route was renamed, the hint is stale, or the field is empty, the single
matching route is used. A hint naming an existing CVC route picks that route;
a hint naming an existing non-CVC route, no CVC route at all, or several CVC
routes without a hint answer `409` with the list of candidates. Apply rechecks
that target under the editor lock before changing models or the allowlist. If
the target changes, run the check again; `force` does not bypass this check. A
run also reports the model diff, the level source, allowlist changes and
warnings. The HTTP API reports conflicts such as a missing route, a changed
target or a refusal by the catalog guard with `409`.

## The coefficients

The multiplier comes from the same `GET /v1/models` response and is a factor on
the provider's base price, not a currency amount. The model menu and the
composer's current-model button gain a badge to the right of the name: `×0.1`,
`×3`, `×10`. The colour comes from the host theme: green up to 0.5, plain text
up to 1.5, warning up to 4, error above that. The tooltip names the fast-mode
multiplier when it differs.

Only models of a provider whose `baseURL` points at `cheapvibecode.ru` get the
badge; the same model id under another provider stays undecorated. A model
without a multiplier in the catalog gets no badge: the plugin does not guess a
price. The badge is not a control, and the `conversation.input.model.label` slot
is left to whoever owns it, so selection stays with the built-in picker.

The browser asks `GET /cvc/coefficients` every `refreshMinutes`. It shares a fresh
catalog cache entry with sync only for the same route. If the configured route is
unavailable, only the coefficient reader may fall back to another matching CVC
route. **Show fast mode** controls whether the tooltip adds the fast-mode
multiplier; with it off the badge shows only the regular multiplier.

## The balance

The sidebar footer gains a **CVC balance** button with a small status dot: green
when every provider answered, yellow when only some did (or while a refresh is
running), red when none did, neutral when no provider is configured. The colours
are theme tokens, so the dot stays readable in the light theme.

Clicking the button opens a panel with one card per route: display name, route
key, `baseURL`, the credential name and whether the key was found, the remaining
balance in provider units, the spend since the previous reading (when
`showDelta` is on), and the domain that actually answered — with the fallback
flag and the attempt count when the first domain did not reply. On an error the
card lists the domains that were tried. The panel can be dragged, remembers its
position in `localStorage` under `cvc:panel-pos`, and offers **Refresh** and
**Reset position**. It stays inside the viewport and does not write into
`document.body`.

`refreshSeconds` is `0` by default: the panel reads the balance when it is opened
or refreshed by hand. A positive value of 15 or more turns on a timer that
re-reads the balance while the panel is open; the timer stops when the panel is
closed. A value between 1 and 14 is raised to 15, and the form refuses it with a
validation error rather than silently changing the number.

An error on one provider is shown on that card and does not prevent the others
from answering. The API key itself never leaves the host: the answer carries
`keySet: true|false` and the numbers.

### The cvc_balance tool

`status` returns the last snapshot in this process without making a request.
Before any reading, `fetchedAt` is `null`. In a route's row, `balanceUnits` is
`null` if no balance was read, and `spentSinceLast` is `null` if no decrease
was measured. Neither means zero. The tool is available only with balance on.

## Domains and failover

CheapVibeCode serves two main domains, `ru.cheapvibecode.ru` and
`cheapvibecode.ru`, and either can fail on its own. On 2026-12-16 the `ru` host
was down at Cloudflare and every request died with `Connect Timeout Error
(attempted address: ru.cheapvibecode.ru:443) (UND_ERR_CONNECT_TIMEOUT)`.

While **Features → Automatic domain fallback** is on (the default), every request
the plugin makes — catalog, coefficients, balance and the installer scripts —
walks an ordered candidate list: the `baseURL` of the route in `llm-pi-ai` first,
then `providers.endpoints`, without repeating the current address. The budget is
`1 + providers.retries` attempts and the candidates are used round-robin, so a
list with a single domain still gets the same number of attempts.

Switch **Automatic domain fallback** off and `providers.endpoints` is ignored:
the same walks use only the route's current `baseURL`, installer paths are
mirrored only onto that origin, and the experimental `providers.modelFallback`
wrapper is not installed even while its own flag is true. `providers.retries`
still applies — the same address is retried — but no domain changes. The manual
domain buttons keep working, so you can still choose the route's domain yourself.

Only network and temporary failures are repeated: the `network` and `timeout`
codes (which covers `UND_ERR_CONNECT_TIMEOUT`) and HTTP 502, 503, 504 and
520–530. Everything else is rethrown at once — a cancellation, `401`/`403`,
other 4xx, malformed JSON, a missing key or an invalid address will not be fixed
by another domain, and retrying them only wastes time and quota. An external
`AbortSignal` stops the walk immediately.

**A fallback never rewrites the stored `baseURL`.** The substitution lives inside
one request; the profile patch keeps the address you configured.

With automatic fallback on, each path in `catalog.installerUrls` is additionally
mirrored onto every candidate origin, keeping the path and the query. The walk is domain-major: all
installer paths on the route's current domain first, then all of them on the next
one. Profiles usually list only the `ru` installers, so without the mirrors a dead
`ru` host would also mean no reasoning-level map — and after switching the route
by hand the working domain is tried first, not the `ru` one from the config.
`levelsSource` reports the URL that actually answered.

### Which domain answered

The domain that really answered is shown, never the configured one pretending it
worked:

- **Balance panel** — each card carries `usedDomain`, the `fallback` flag and the
  attempt count; on an error the card lists the domains that were tried.
- **Settings page → Last requests** — the catalog/models domain from the last run
  (`endpointDomain`, with `endpointFallback` and `endpointAttempts`), the balance
  domain per provider, and the last intercepted model request. Without data the
  row says "no data yet" instead of guessing.
- **Agent tools** — `cvc_catalog` returns `endpointDomain`, `endpointAttempts`
  and `endpointFallback`; `cvc_balance` returns `usedDomain`, `fallback` and
  `attempts` per provider.

### Switching the endpoint by hand

Automatic failover covers a request while the feature switch is on, but sometimes
you want the route itself to point at the working domain. The **CheapVibeCode domain** block on the settings
page draws one button per entry of `providers.endpoints`: the label is the
hostname, the tooltip is the full URL, and the current domain is marked and
disabled. One click writes the `baseURL` of the CVC route resolved by
`providers.match` (the same resolution as catalog sync: a renamed provider is
found by its `baseURL`, `catalog.provider` is only a hint) in the `llm-pi-ai`
row through `configEditor.edit()`, so the file comments and every other field
and route stay intact, and drops the catalog cache so the next request goes to
the new domain. There is no Save button here: it is an emergency switch, not a
setting. These buttons are also the manual way to change the domain while
automatic fallback is off.

The same thing over HTTP is `POST /cvc/endpoint` with `{baseURL}`. The address
must be present in `providers.endpoints` (`400` otherwise), and a missing or
ambiguous patch row or provider route answers `409`.

### Experimental: model request interception

`providers.modelFallback` (on by default) wraps `globalThis.fetch` while
**Features → Automatic domain fallback** is on. Turning that main switch off
removes the wrapper even if this flag stays true. This is the only place a model
request can be moved to another domain: `dsh-llm-pi-ai` builds
its OpenAI client with `fetch: undefined`, and the SDK takes the global function
when it creates a client for a stream. DSH's own retry repeats the request
against the same `baseURL`, so a dead domain ends the session even when the other
one is alive.

The wrapper is deliberately narrow:

- only inference requests to CVC hosts — the host must match a candidate and the
  path must end with `/chat/completions`, `/responses` or `/messages`. The
  catalog, the balance, the installers and foreign hosts are never touched;
- only connection-phase failures, that is a `fetch` rejection whose `code`
  (searched along the `cause` chain) is one of `UND_ERR_CONNECT_TIMEOUT`,
  `ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`, `ENETUNREACH`, `EHOSTUNREACH` or
  `ETIMEDOUT`. An HTTP response — including 4xx and 5xx — and an error in the
  middle of a stream are passed through: DSH's built-in retry owns those;
- only replayable bodies. A string, `Buffer`, `TypedArray`, `ArrayBuffer`,
  `URLSearchParams`, `Blob` or `FormData` can be sent again; a `ReadableStream`
  or an async iterable is read once, so such a request goes to the original
  `fetch` without a retry;
- an aborted `init.signal` stops the rotation, and the stored `baseURL` is never
  changed.

On retry the request is moved onto the next candidate's base: if the URL starts
with a candidate base (`origin` plus a path such as `/custom/v1`), that base is
replaced wholesale and the rest of the path, the query and the hash are kept. If
no base matches, only the origin is swapped and the path stays as the SDK built
it, so `/v1` is not duplicated. The wrapper is removed when the flag is turned
off and when the plugin stops, and only if `globalThis.fetch` is still ours:
another plugin's wrapper is left alone. Every install captures its own neighbour
in the chain, so a wrapper that another plugin kept a reference to stays
transparent after our removal instead of looping, and chaining survives
re-installation. The report of the last intercepted request is available as
`lastModelRequest` in `GET /cvc/state` and is shown on the settings page.
`fallback` in that report is only true when the domain actually changed: a retry
that succeeded on the same domain is not a failover.

**Limits:** the interception does not fix a wrong key, a quota refusal or any
HTTP error, does not replace DSH's retry, and depends on a private contract —
that pi-ai's OpenAI client uses the global `fetch` with a URL string and a
replayable body. If that changes, the wrapper stops matching and model requests
simply go through untouched.

## HTTP contract

All `/cvc` routes, including `/cvc/health`, use DSH's connection authorization.
The signed-in web UI uses its existing same-origin DSH session cookie, not the
CVC key. Without the web server or a compatible authorization service, the HTTP
prefix is not registered; the enabled agent tools are still available.

| Method | Path | Body | Answer |
|---|---|---|---|
| GET | `/cvc/state` | — | `{version, features, config, configShape, status, lastRun, patchPath, rowId, endpoint, lastBalance, lastModelRequest, onboarding}` |
| PUT | `/cvc/config` | `{config}` | `{ok, config, features, configShape, endpoint, lastBalance, lastModelRequest, onboarding}`; on error `400` with `fields` |
| POST | `/cvc/endpoint` | `{baseURL}` | `{ok, config, features, endpoint, lastBalance, lastModelRequest, onboarding}`; `400` when the address is not in `providers.endpoints`, `409` when the row or the route is missing or ambiguous |
| POST | `/cvc/onboard` | `{apiKey?, provider?, baseURL?, defaultModel?, reasoningEffort?, setDefault?}` | `{ok, provider, baseURL, usedBaseURL, created, models, levelsSource, defaultModel, reasoningEffort, keyStored, warnings}`; `400` on bad input, `401` when the key is rejected, `409` on a route conflict, `502` on another upstream failure |
| POST | `/cvc/run` | `{action: 'plan' \| 'apply', force?}` | the run result |
| GET | `/cvc/coefficients` | — | `{models, providers, fetchedAt, stale}`; `404` when the function is off |
| GET | `/cvc/balance` | — | `{providers, fetchedAt}`; `404` when the function is off |
| GET | `/cvc/health` | — | `{ok, version}` |

`features` carries the four switches: `catalogSync`, `coefficients`, `balance` and
`domainFallback`. `endpoint` is `{provider, currentBaseURL, endpoints, retries}`, where
`currentBaseURL` is the `baseURL` the route actually stores in the profile patch
(`''` when the patch cannot be read). `lastBalance` is the snapshot the balance
panel already took — `{fetchedAt, providers: [{provider, displayName, usedDomain,
fallback, attempts, balanceUnits, balanceError}]}` — or `null` before the first
reading; opening the page never spends a balance request. `lastModelRequest` is
the report of the last intercepted model request, or `null`.
`onboarding` is `{routeConfigured, provider, baseURL, apiKeyRef, keyConfigured,
keySource, keyWritable, candidates, hint}` — the block the settings page uses
to show the connection form or its status; it never contains the key itself.

Both write routes answer with the same fresh blocks, so the page needs no second
request: `PUT /cvc/config` returns the new `endpoint` (saving can change
`providers.endpoints` and `providers.retries`) and the resulting `configShape`,
and `POST /cvc/endpoint` returns the new `currentBaseURL`. The endpoint switch
does not return `configShape`, because it does not touch the plugin row — the
page keeps whatever shape the patch already had, including the 1.x hint.

DSH returns `401` without valid authentication and `403` when access is
forbidden, including cross-site requests. If the authorization check fails
internally, the plugin returns `503`. Once authorized, a write request without
`application/json` gets `415`, a body over 64 KB gets `413`, an unknown path
gets `404`, and a wrong method on a known path gets `405`.

## Compatibility

The plugin leans on a few UI surfaces of DSH that are not part of a stable public
API: the `settings.section` and `settings.section.icon` slots, the
`plugins.bundle.config` block, the `sidebar.footer.action` button, and the
`data-model-id` / `data-provider-id` attributes the model selector writes. The
balance panel does not use `shell.overlay`; it is positioned inside the sidebar
slot. [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md) lists each surface with its
failure mode and the client modules the manifest declares via
`dsh.client.inject`. The current release (2.2.1) is checked on DSH `0.4.0-rc.1`;
the declared range is `>=0.2.2-rc.3 <0.5.0-0` and lives in the top-level
`engines.dsh` of `package.json`.

## Limits

- Levels are scraped from the installer, not from an API. If both installer URLs
  are unreachable, existing levels are preserved and only new models fall back
  to the full `supports_reasoning` row; the run reports `levelsSource: none`.
- The CVC catalog is not filtered by key: `/v1/models` lists every model, while
  availability is decided per request (`403 This model is not enabled for the
  API key`). The plugin therefore cannot hide models your key cannot call.
- The DSH schema constrains the **keys** of `reasoningEfforts`
  (`off/minimal/low/medium/high/xhigh/max`); values are arbitrary wire
  spellings. That is why the installer's `thinking` level travels as
  `high: thinking`, and the plugin reproduces it.
- A model whose catalog entry declares no modalities keeps the current entry's
  `input`; a declared `supports_vision: false` drops `image`.
- A route configured with `modelOverrides` is refused with an explicit error:
  DSH does not accept `modelOverrides` beside a `models` list, so such a route
  must be converted to an explicit list first.
- The coefficient badge is drawn in the composer model menu and on the
  current-model button. The `/model` command uses its own popup without the same
  row attributes, so it stays undecorated.
- Badge matching folds case, dots and underscores in a model id to a dash, because
  the CheapVibeCode catalog and the DSH adapter may spell the same model
  differently. When that still leaves more than one candidate, no badge is drawn.
- The balance is shown in the provider's own units, exactly as `/v1/balance`
  reports them; the plugin does not convert them to money.
- Automatic runs write through the same editor, but only when the HMR service of
  the host exposes a usable transaction context. On a host where it does not, the
  timer computes the diff and logs a warning instead of writing; run
  `cvc_catalog action=apply` or the **Apply catalog** button in that case.
- No background work while off: with all three functions switched off the plugin
  starts no timer and makes no provider request.

## Verify and roll back

```powershell
# plan without writing
cvc_catalog action=plan
# copy the patch before the first apply
Copy-Item ~\.dsh\profiles\desktop\cordis.patch.yml ~\.dsh\profiles\desktop\cordis.patch.yml.bak-manual
cvc_catalog action=apply
```

The profile is not a git repository, so a file copy is the rollback.

## Development

```powershell
npm install
npm test                    # node --test test/*.mjs
npm run build               # rebuilds client.js from src/client/**
node tools/assert-pack.mjs  # checks the npm tarball contents
```

`index.js` and `lib/**` are plain ESM and run without a build step. The browser
half is compiled from `src/client/**` into `client.js`; the compiled file is
committed, so the package works from npm and from git without running a build
on the user's machine. CI rebuilds it and fails when the committed file differs
from the sources, and a separate job checks that the tarball contains the files
the package promises.

The build uses `tsdown`, whose own `engines` field requires Node `^22.18` or
`>=24.11`, so CI builds on Node 22. Installing from npm and running the plugin
work on Node 20 or newer: the compiled `client.js` is in the package, and
installing from npm does not run a build script.

Because a locally linked bundle is linked by directory rather than copied,
editing its files does not load new code by itself: DSH picks the new module up
after a profile reconcile (any patch-file change) or an application restart.

Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
Upgrading: [docs/UPGRADING.md](docs/UPGRADING.md).
Compatibility: [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md).
Screenshots: [docs/screenshots](docs/screenshots) and [docs/DETAIL.md](docs/DETAIL.md)
(settings page, coefficient badges, balance panel and fallback).

## Security

See [SECURITY.md](SECURITY.md). The plugin contacts only the provider hosts and
installer URLs from its own configuration, the API key is resolved on the host
by name and never reaches the browser, and npm releases carry provenance from
GitHub Actions.

## Moved from

The coefficient and balance functions come from two earlier plugins,
`cvc-model-coeff-plugin` and `cvc-balance-plugin`. Both repositories stay online
as archives and should be removed from the profile when this plugin is
installed; [docs/UPGRADING.md](docs/UPGRADING.md) has the exact steps.

## Artwork

The plugin icon is the [CheapVibeCode logo mark](https://cheapvibecode.ru/assets/logo-mark.svg),
taken from the service's site on 16 December 2026. It identifies the service this
plugin connects to. CheapVibeCode and its mark belong to their owner; the plugin is
not an official CheapVibeCode product.

## License

MIT © 2026 mikel38487
