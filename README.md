# Flux Explorer

A blockchain explorer for the [Flux](https://runonflux.com) network, built around what makes Flux
different: thousands of FluxNodes that take turns producing a block every 30 seconds, and the cloud they
run. It is made to sit beside [fluxd-rattle](https://github.com/Sikbik/fluxd-rattle), an archive node that
checks the whole chain from genesis.

![The home page: a globe of FluxNodes with each new block's payments](docs/screenshots/home.webp)

## What is in it

- **Pulse**: a live WebGPU globe of the network; each block flares at its producer and sends payments to the
  three nodes it pays.
- **Blocks and transactions**: who produced each block and whom it paid. Your browser re-checks the header
  hash, the Merkle root and the producer's signature from the block's own bytes.
- **FluxNodes**: every node, the payment queues, how spread out the operators are, and a page per node.
- **Cloud**: the capacity every FluxNode offers, and every app running on it: what each asks for, the nodes
  running it on the globe, and what was paid for it on chain. Each node page lists the apps it runs.
- **Addresses**: balance over time, counterparties, and on each parallel chain the FLUX claimed and still to
  claim, with where every claim was paid. A history also exports as a CSV for tax software (Koinly,
  CoinTracker, CoinLedger, Summ or a plain spreadsheet), with the price of FLUX at the time of each row.
- **Constellation**: a map of how FLUX moves between addresses, followed up to four hops from any of them,
  back to where it came from or on to where it went.
- **Rich list, Observatory, Supply**: who holds FLUX, how the chain behaves over time, whether the block
  lottery is fair, and the emission schedule.

![The constellation: two hops around the address FluxOS app payments go to](docs/screenshots/map.webp)

![Flux Cloud: the capacity of every FluxNode and what apps reserve of it](docs/screenshots/cloud.webp)

## Data

The explorer reads one of three sources. It picks one by itself, and `?source=` chooses another.

| Source | Reads | Notes |
|---|---|---|
| `rattle` | fluxd-rattle's [explorer API](docs/API.md), served beside the site | History views need its explorer index |
| `public` | The public Flux APIs | Live mainnet with no server of your own |
| `demo` | A simulation in the browser | Made-up data for trying things out |

Automatically: `rattle` when `/api` answers next to the site, otherwise `public`.

The Cloud pages read FluxOS itself (`api.runonflux.io` and `stats.runonflux.io`) whatever the source. Of an
app's specification only names, images, resources, ports and domains are read, never its environment,
commands or credentials.

For parallel assets an address page asks [Flux Fusion](https://fusion.runonflux.io) about the address it
shows (not in the demo), and reads what each address a claim was paid to holds from a public node of that
chain (publicnode, TronGrid, AlgoNode and a Kadena community node), which so learns that address. Putting the
section away stops those reads.

Dollar figures and the price on each row of a tax export come from a small service at
[fluxprice.example.org](https://fluxprice.example.org), which works out FLUX's price every five minutes from
trades on Gate and Base, back to May 2021. The CSV is made in your browser, which fetches only the
months it needs, so the price service learns which months an export covers but never the address. If the
service gives nothing, the dollar figures are left out and exports leave the price columns empty. To read
another copy of it, name it to the server in `EXPLORER_PRICES`, which tells the site and allows it (a site
served by anything else takes `VITE_PRICES_URL` when it is built).

What each source's terms allow is in [third-party notices](docs/THIRD_PARTY.md).

## Develop

Needs Node 24 or later.

```sh
cd web
npm ci
npm run dev    # /api goes to EXPLORER_API_TARGET, by default http://127.0.0.1:8124
npm run lint && npm test && npm run build
```

## Deploy

In production the built site is served by a small web server written in Rattle
([server notes](docs/SERVER.md)), which also passes `/api` and the live event stream on to fluxd-rattle.
`deploy/build.sh` builds both and packs them into an image that holds nothing else:

```sh
deploy/build.sh
docker run --ulimit nofile=8192:8192 -p 8080:8080 flux-explorer --api <fluxd-rattle host>:8124
```

TLS belongs to whatever stands in front of it. Every flag has a variable too (`EXPLORER_API`,
`EXPLORER_PRICES`, `EXPLORER_PUBLIC_URL`), which is how a Flux app sets them.

[deploy/flux](deploy/flux/README.md) has the app specification that runs the explorer on Flux beside its own
fluxd-rattle, and a script that rehearses it on any Docker server.

## Layout

- `web/`: the web app (React, TypeScript, Vite; a three.js WebGPU globe)
- `server/`: the web server, in Rattle
- `deploy/`: the container build and the Flux app specification
- `docs/`: the API, server notes and third-party notices

## License

[MIT](LICENSE). Fonts, map data and other third-party work are listed in
[docs/THIRD_PARTY.md](docs/THIRD_PARTY.md).
