# CVC catalog, coefficients and balance

![CVC plugin at a glance: settings, model picker with coefficient badges, and balance panel](screenshots/overview.en.png)

CheapVibeCode serves two main domains, `ru.cheapvibecode.ru` and
`cheapvibecode.ru`, and either can fail on its own. While **Features → Automatic
domain fallback** is on (the default), every request this plugin makes — catalog,
coefficients, balance and the installer scripts that carry the reasoning levels —
walks an ordered candidate list: the `baseURL` of your provider route first, then
`providers.endpoints`. Only network failures,
timeouts and HTTP 502/503/504/520–530 are repeated, up to `1 + providers.retries`
attempts. A wrong key, a quota refusal or any other 4xx is reported at once, and
the address stored in your profile patch is never rewritten by a fallback.

Switch **Automatic domain fallback** off and `providers.endpoints` is ignored:
plugin requests use only the route's current `baseURL`, installer paths are
mirrored only onto that origin, and the model wrapper described below is not
installed even when `providers.modelFallback` is true. `providers.retries` still
repeats that same address. The manual domain buttons keep working.

The settings page has a **CheapVibeCode domain** block with one button per
configured endpoint: one click writes that address into the provider route of
the profile patch, keeping every other field, every other route and the file
comments, and drops the catalog cache so the next request goes to the new domain.

Under the run summary, **Last requests** shows which domain actually answered the
catalog, the balance and the last intercepted model request — and says "no data
yet" instead of guessing when there is none. The balance panel shows the same per
provider, together with the domains that were tried when nothing answered.

`providers.modelFallback` (on by default, while automatic domain fallback is on)
is an **experimental** extra: it wraps the host's global `fetch` and repeats a model request on the next domain when the
connection itself fails. It touches only inference requests to CVC hosts, only
connection-phase errors, and only bodies that can be sent again; it never
replaces DSH's own retry and is removed when you turn the flag off or stop the
plugin.
