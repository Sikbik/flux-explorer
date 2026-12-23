# The explorer on Flux

[flux-spec.json](flux-spec.json) is the app as Flux runs it: two containers of one app, on its own
private network. Nothing else is needed but the price service, which the browsers ask themselves.

| Component | Image | What it does | CPUs | Memory | Disk |
|---|---|---|---:|---:|---:|
| `daemon` | `ghcr.io/sikbik/fluxd-rattle` | [fluxd-rattle](https://github.com/Sikbik/fluxd-rattle), which keeps the chain and the explorer's index | 1 | 3500 MB | 50 GB |
| `explorer` | `ghcr.io/sikbik/flux-explorer` | The website and its server, the only part with a published port | 0.2 | 100 MB | 1 GB |

It asks for two instances and fits any node, Cumulus included. More processors make a new instance's
first sync quicker and do little else.

Flux rounds a price up to the next $0.49 or $0.99, so these figures take the whole step: two
instances cost $2.49 a month with them (rates of December 2026). The chain and index take about
29 GB today and grow by some 10 MB a day; the memory is far above the daemon's own use (about 600 MB),
because the disk cache of its volume counts against it during the first sync.

| Variable | Component | |
|---|---|---|
| `FLUXD_INDEX=on` | daemon | The explorer needs the index |
| `FLUXD_RPC=off` | daemon | Nothing asks its JSON-RPC |
| `EXPLORER_API` | explorer | The daemon on the private network: `flux<component>_<app>:8124`, so it changes with the app's name |
| `EXPLORER_PRICES` | explorer | The service that the dollar figures come from |
| `EXPLORER_PUBLIC_URL` | explorer | The address people use, so that a shared link can show its picture |

The settings of the web server are all described in [the server notes](../../docs/SERVER.md), and those of
the daemon in [its usage guide](https://github.com/Sikbik/fluxd-rattle/blob/main/docs/USAGE.md).

## Rehearsing it on a server

[simulate.sh](simulate.sh) runs the specification on any Docker host the way a FluxOS node runs one instance:
the same container names, private network, CPU, memory and disk limits, volumes and published ports. nginx
with a certificate stands in for Flux's load balancer.

```sh
deploy/build.sh ghcr.io/sikbik/flux-explorer:latest   # and the daemon's image, see its usage guide
deploy/flux/simulate.sh up                             # FLUX_SIM_HOST names the server
deploy/flux/simulate.sh nginx                          # a certificate and site for each domain in the spec
deploy/flux/simulate.sh status
```

What still differs on Flux: the spec asks for two instances, there is one here; Flux checks the nodes'
speed and may move an instance, which then syncs again from nothing; and FluxOS restarts stopped containers
itself, where here Docker does.

## Before deploying it on Flux

1. Push both images to a public registry, under the names that the spec gives.
2. Point the domain at the app with a CNAME to `<app name>.app.runonflux.io`, and put the domain in
   `domains` and `EXPLORER_PUBLIC_URL`.
3. Expect every new instance to sync the chain from genesis before it can show all of it. On two fast
   processors that takes about an hour ([measured](https://github.com/Sikbik/fluxd-rattle/blob/main/docs/BENCHMARKS.md#on-a-small-machine));
   with the spec's one, a few hours, more on a server's slower cores. Until then the site says that it is
   syncing.
4. The daemon needs a processor with AVX2, which the specification cannot require.
5. The owner and the payment are set when it is registered.
