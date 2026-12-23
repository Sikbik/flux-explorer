# Third-party work

The build writes the explorer's MIT licence, then the licence of every bundled package, to `licenses.txt`
beside the site, and the footer links to it. Besides those packages:

- **Fonts**: Montserrat, Open Sans and IBM Plex Mono, under the SIL Open Font License 1.1, bundled through
  Fontsource.
- **World map**: `web/public/data/land.bin` is built by `web/scripts/build-land.mjs` from Natural Earth
  1:50m land data (public domain), through the world-atlas package (ISC).
- **Flux symbol and logo**: `web/public/brand/` holds the Flux symbol from the Flux media kit, and
  `web/scripts/card/` the Flux logo that is drawn on the link cards in `web/public/og/`. The Flux name and
  logo belong to their owners; these files are not covered by this repository's MIT license. The picture behind
  the cards is generated art, made for this project.
- **Web server**: links code of the Rattle toolchain, among it the verified zlib example that packs API
  answers (Apache-2.0, with ported parts under their own licences). `deploy/build.sh` puts those licences
  and notices into the image under `/licenses`.
- **Prices**: read from the price service at [fluxprice.example.org](https://fluxprice.example.org), which works
  them out from public trades on Gate and Base. They are for non-commercial use.
- **Live data**: without a node, the site reads the Flux project's public APIs from the browser. Node locations
  and capacity figures come from stats.runonflux.io, apps from api.runonflux.io, and parallel asset claims
  from fusion.runonflux.io. Balances on other chains come from publicnode (Ethereum, BNB Chain, Avalanche,
  Polygon, Base, Solana), TronGrid, AlgoNode and api.chainweb-community.org (Kadena).
