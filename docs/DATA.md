# Data and privacy

The site has no accounts, no cookies, no analytics and no trackers. It keeps your choices and your last six
searches in your browser's own storage. Its fonts and scripts come from the same server as the page.

Your browser asks each service below by itself, so each one sees your IP address, as any website does.

## The chain

| Source | Who is asked | Notes |
|---|---|---|
| `rattle` | The explorer's own server, which passes the question to its [fluxd-rattle](https://github.com/Sikbik/fluxd-rattle) node | The server's log has the pages that were asked for, but no IP addresses. Transactions, addresses and statistics need the node's explorer index |
| `public` | `api.runonflux.io` and `explorer.runonflux.io`, run by the Flux project | They learn which blocks and addresses you look at. [What these APIs can't answer](../web/src/data/README.md#the-limits-of-the-public-apis) |
| `demo` | Nobody | A simulation. None of it is real, and the site says so |

The site uses `rattle` if `/api` answers beside it, and `public` otherwise. `?source=` picks another one for a tab,
and the display menu picks one for good.

A block page doesn't rely on any of them alone. The browser works out the header hash, the Merkle root and the
producer's signature again from the raw block. That shows that the block is whole and signed by the node that it
names. Whether that node was due, and whether each transaction is valid, only a node can check.

## Around the chain

| What you see | Who is asked | What they learn |
|---|---|---|
| Where nodes are, and what they offer | `stats.runonflux.io` | Nothing about what you look at: the list has all nodes |
| Apps on Flux | `api.runonflux.io` | Which app you open, and which payment for an app |
| FLUX claimed on other chains | Flux Fusion, at `fusion.runonflux.io` | The Flux address that you look at |
| What a claim's destination holds today | A public node of that chain: PublicNode, TronGrid, AlgoNode, or Kadena's community node | The address on that chain. Fold the section away and they are not asked |
| Prices | The price service at [fluxprice.example.org](https://fluxprice.example.org) | Which months you need prices for, never an address |

**App specifications** carry environment variables, commands and registry logins next to what an explorer should
show. The site reads only names, descriptions, owners, images, resources, ports, domains and placement rules. It
never shows or keeps the rest.

**A tax export** is made in your browser. Nobody else sees the file.

**Prices** are worked out every five minutes from public trades on Gate and Base, back to May 2021. If the service
is away, dollar figures are left out and exports leave their price columns empty. To read them from somewhere
else, set [`EXPLORER_PRICES`](../server/README.md#run) on the server, or `VITE_PRICES_URL` when you build the site for
another web server.
