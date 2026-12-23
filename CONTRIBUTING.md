# Contributing

Bug reports, ideas and pull requests are welcome. For anything larger than a fix, open an issue first, so that
nobody works on something that won't fit. A weakness in security goes [another way](SECURITY.md).

## The site

You need Node 24 or later.

```sh
cd web
npm ci
npm run dev           # http://localhost:5173

# What CI runs:
npm run lint && npm test && npm run typecheck && npm run build
```

The page reads mainnet through Flux's public APIs. If a [fluxd-rattle](https://github.com/Sikbik/fluxd-rattle) node
answers at `127.0.0.1:8124`, or where `EXPLORER_API_TARGET` points, it reads that. `?source=demo` needs no network
at all. The tests run against recorded answers.

```text
web/src/
  data/            one interface for the chain, and its three sources (README inside)
  chain/           Flux's rules, and the checks that a block page runs
  fluxos/ fusion/  apps on Flux, and claims on other chains
  prices/          reads a price service, if the site has one
  globe/           the globe, on WebGPU or WebGL 2, and a still picture where there is no graphics card
  constellation/   the map: walking, layout, drawing, replay
  features/        one folder for each page
  ui/ viz/ design/ parts, charts, and the design tokens
web/labs/          the globe and the map alone, with made-up data
```

`npm run dev` also serves the lab of the globe, at `/labs/globe.html`. The one of the map has a server of its own:
`npx vite --config labs/constellation/vite.config.ts`.

## The web server

It is written in [Rattle](https://github.com/anthropics/rattle), whose compiler checks proofs. The
[server's page](server/README.md#build) says how to get the toolchain and build it. Nothing else needs that: the
image takes the finished program from a release. A pull request doesn't run the server's tests, because the compiler
takes hours to build, so please say there that they passed for you.

## How the parts fit together

- `web/src/data/contract.ts` is the only thing between a source and a view. A view never knows which source
  answered. A source that can't answer throws a `SourceError`, and the views know its kinds.
- The globe loads on its own and talks to the rest only through `web/src/globe/types.ts`.
- The server knows nothing about Flux. It serves files and passes `/api` on to fluxd-rattle's
  [web API](https://github.com/Sikbik/fluxd-rattle/blob/main/docs/API.md), whose shapes `contract.ts` mirrors.

## Conventions

- **Amounts** are zatoshis, in decimal strings or `bigint`, and never floating point.
- **App specifications** carry environment variables, commands and logins. Read only the fields that are safe to
  show, and never keep the others.
- **TypeScript** is strict, and imports use the `@/` alias. The React Compiler memoises, so `useMemo` and
  `useCallback` are only for what you measured.
- **Design**: an instrument or a star atlas, not a dashboard of cards. Rulers with ticks, hexagons, spaced capitals
  for labels, thin large figures, no boxes around things. The colours of the tiers mean tiers and nothing else.
  Every value is in `web/src/design/tokens.css`.
- **Words** are plain English that a newcomer to Flux understands. `npm run lint` also refuses em dashes, and paths
  into somebody's home directory.
- **Branches**: work goes to `development`, and moves to `main` in batches. [The same checks](.github/workflows/ci.yml)
  run on both and on every pull request. They also build the image and look at each page in a browser. On `main` they
  end with publishing that image.
