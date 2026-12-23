# Flux Explorer

A block explorer for the [Flux](https://runonflux.com) network, made by the community: a live globe of every
FluxNode, blocks that your own browser checks, and a map of who pays whom.

**[See it live at explorer.stache.beer](https://explorer.stache.beer)**

[![The home page: a globe of the FluxNodes, the newest blocks beside it, and who is paid next](docs/images/home.webp)](https://explorer.stache.beer)

On Flux, thousands of FluxNodes take turns producing a block every 30 seconds, and the same nodes run a cloud.
This explorer is built around that. It reads the chain from
[fluxd-rattle](https://github.com/Sikbik/fluxd-rattle), an archive node that checks every block from the first
one on, or from Flux's public APIs when it has no node of its own.

> [!NOTE]
> The project is young and changes quickly. Don't let it be the only thing you check before you send money.

## What it shows

- **Pulse.** The network as a globe. Each new block flares where it was produced, and its payments travel to
  the three nodes that it pays.
- **Blocks and transactions.** Who produced a block, whom it paid and what it carried. Your browser works out
  the header hash, the Merkle root and the producer's signature again, from the block's own bytes.
- **FluxNodes.** Every node, the queues in which they are paid, and how many operators hold how much. Each node
  has a page, with the apps that run on it.
- **Cloud.** What all nodes offer together, and every app on them: what it asks for, where it runs and what was
  paid for it.
- **Addresses.** The balance over time, everyone an address dealt with, and the FLUX it claimed or can still
  claim on other chains. A history exports as a CSV for tax software (Koinly, CoinTracker, CoinLedger, Summ) or
  a spreadsheet.
- **Constellation.** FLUX moving between addresses, drawn as stars and followed up to four hops, back to where
  it came from or on to where it went. The whole history can be replayed.
- **Rich list, Observatory, Supply.** Who holds FLUX, how the chain behaves over time, whether the block lottery
  is fair, and what is still to come.

| The constellation around FluxOS app payments | Every FluxNode in its payment queue |
|:---:|:---:|
| ![A map of the addresses around the one that receives FluxOS app payments, two hops deep](docs/images/map.webp) | ![Three fields of hexagons, one for each node waiting to be paid](docs/images/nodes.webp) |
| **What the Flux cloud offers, and how much is taken** | **A block, checked in the browser** |
| ![Gauges of the processors, memory and storage that apps have reserved](docs/images/cloud.webp) | ![Three green seals: the hash, the Merkle root and the signature of a block are right](docs/images/block.webp) |

## Run your own

This serves the explorer at [localhost:8080](http://localhost:8080), with live data from Flux's public APIs:

```sh
docker run --rm -p 8080:8080 ghcr.io/sikbik/flux-explorer
```

With a node of its own it depends on nobody else for the chain, and shows more: everyone an address ever dealt
with, the constellation from whole histories, balances over time, and the blocks that each node produced. That
takes x86-64 Linux with AVX2 and 35 GB of disk:

```sh
curl -LO https://raw.githubusercontent.com/Sikbik/flux-explorer/main/compose.yaml
docker compose up -d
```

The node first checks the whole chain. That takes
[from ten minutes to a few hours](https://github.com/Sikbik/fluxd-rattle/blob/main/docs/BENCHMARKS.md), depending on the
computer. The site is up right away and says how far the node has come.

Both also run as an app on Flux itself: [deploy/flux](deploy/flux/README.md) has the specification and what it
costs. For dollar figures, give the site a [price service](docs/DATA.md#prices).

## Where the data comes from

The site finds its source by itself. `?source=` in its address picks another.

| Source | What it reads |
|---|---|
| `rattle` | The fluxd-rattle node beside it |
| `public` | Flux's public APIs, if there is no node |
| `demo` | A simulated network that runs in the page, also offline |

Apps, the places of nodes and prices are not on the chain. [Data and privacy](docs/DATA.md) says where each comes
from, and what those services learn from a visit.

## Develop

With Node 24 or later:

```sh
cd web
npm ci
npm run dev
```

The page reads Flux's public APIs until a node answers at `127.0.0.1:8124`. [Contributing](CONTRIBUTING.md) has the
checks, the conventions, and how the parts fit together.

## Find your way around

```text
web/       the site: React, TypeScript, and a three.js globe on WebGPU
server/    the web server, in Rattle, with proofs that it can't panic or leave the site's folder
deploy/    the container image and the Flux app
docs/      data and privacy, and third-party work
```

| Page | What it answers |
|---|---|
| [Data and privacy](docs/DATA.md) | Where does each figure come from, and who learns what I look at? |
| [The web server](server/README.md) | Which settings are there, what does it serve, and what is proved? |
| [On Flux](deploy/flux/README.md) | How do I run it as a Flux app, and what does that cost? |
| [Contributing](CONTRIBUTING.md) | How do I build, test and change it? |
| [Third-party work](docs/THIRD_PARTY.md) | What in here is by others, and under which terms? |

## License

[MIT](LICENSE). Fonts, map data and other work by others keep [their own licenses](docs/THIRD_PARTY.md). The Flux
name and logo belong to their owners. This is a community project; Flux's official explorer is at
[explorer.runonflux.io](https://explorer.runonflux.io).
