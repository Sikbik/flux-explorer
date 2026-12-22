# Explorer API

fluxd-rattle serves this API and owns its specification:
[docs/API.md in fluxd-rattle](https://github.com/Sikbik/fluxd-rattle/blob/development/docs/API.md).

The explorer's side of it:

- The web app reads it under `/api/v1` on the site's own origin; the web server passes it on unchanged,
  apart from compressing large answers.
- The shapes the app expects are in [`web/src/data/contract.ts`](../web/src/data/contract.ts), and
  [`web/src/data/sources/rattle.ts`](../web/src/data/sources/rattle.ts) checks every answer against them.
- History (transactions, addresses, statistics, search) needs the daemon's explorer index. Without it
  those endpoints answer `501 index_disabled`, and while it is being built `503 index_building`.
