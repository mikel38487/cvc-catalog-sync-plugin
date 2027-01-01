# CVC catalog, coefficients and balance

![CVC plugin at a glance: settings, model picker with coefficient badges, and balance panel](screenshots/overview.en.png)

The plugin works with the CheapVibeCode route stored in the DSH profile and calls
only the route's `baseURL` (plus the addresses in `catalog.installerUrls` for
reasoning levels). It does not switch domains and does not wrap
`globalThis.fetch`. `providers.retries` (0 to 10, default 5) repeats only network
failures, timeouts and HTTP 502/503/504/520-530 on that same address, up to
`1 + providers.retries` attempts; a wrong key, a quota refusal or any other 4xx
is reported at once, and the stored `baseURL` is never rewritten.

Choosing the best CheapVibeCode domain is done by the official
[CheapCode Helper](https://ru.cheapvibecode.ru/docs#helper) (a system service and
a marked `hosts` block). Version 3.0.0 removed the former automatic domain
fallback, the `providers.endpoints` / `features.domainFallback` /
`providers.modelFallback` settings, the one-click domain switcher and
`POST /cvc/endpoint`; these keys in an old profile patch are ignored when read and
dropped on the next save.

The settings page has three function switches — catalog sync, coefficients and
balance — and the parameter groups: Catalog, Coefficients, Balance and Advanced
(provider lookup, timeout, `retries`, level cache). A disabled function registers
no route, timer, tool or UI element; the page itself always stays. The **Connect
CheapVibeCode** onboarding block offers the two main CVC domains as the starting
`baseURL`.
