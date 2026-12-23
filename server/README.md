# The web server

A small web server for the explorer, written in [Rattle](https://github.com/anthropics/rattle), a dialect of Rust
whose compiler checks proofs. It does three things:

- serves the built website from memory,
- forwards `/api/*` to the [web API](https://github.com/Sikbik/fluxd-rattle/blob/main/docs/API.md) of fluxd-rattle,
  and compresses its answers,
- follows the API's event stream once and passes every event on to all browsers.

It is one program without any library or file of its own, and serves everyone from a single thread. It speaks
plain HTTP/1.1. TLS belongs to whatever stands in front of it.

## Build

Most people don't need to: the image `ghcr.io/sikbik/flux-explorer` has the server and the site.

The Rattle toolchain is not part of this repository. The build takes it from a checkout of
[fluxd-rattle](https://github.com/Sikbik/fluxd-rattle) beside this one. That project describes
[how to get it](https://github.com/Sikbik/fluxd-rattle/blob/main/docs/DEVELOPMENT.md#get-the-toolchain), which takes
some hours once. Then, from `server/`:

```sh
bazel build //:flux_explorer      # checks every proof, then builds the program
bazel test //...                  # all tests
```

With a toolchain in another place, add `--override_module=rattle=/path/to/rattle/rattle`. The first build
checks the standard library once. On four processors that takes about eight minutes, up to 10 GB of memory and
13 GB of disk. The program is then at `bazel-bin/crates/flux_explorer/flux_explorer`. It is statically linked
and needs no other file, so it runs in an empty container. The notes about AVX-512 that the build prints are
about parts of the compressor that the server doesn't use.

While working on a crate, `bazel run //crates/NAME:NAME.dev` checks its proofs in seconds and lists the
open goals. Only a build or a test gives a verdict.

## Release

The image takes the finished program from a [release](https://github.com/Sikbik/flux-explorer/releases) of this
repository, so that anyone can build it with nothing but Docker. After a change to the server, make the next release
once that change is on `development`:

```sh
server/release.sh       # checks every proof, runs every test, and packs flux_explorer.tar.gz
gh release create server-2 server/flux_explorer.tar.gz --target development --title "Web server 2" --notes "What is new"
```

Then put its name and the checksum that `release.sh` printed into the [Dockerfile](../Dockerfile). The same code gives
the same program, byte for byte, so with the toolchain anyone can check what a release holds.

## Run

```sh
flux_explorer --root web/dist
```

| Flag | Variable | Default | |
|---|---|---|---|
| `--root FOLDER` | `EXPLORER_ROOT` | none, required | The built website |
| `--listen IP:PORT` | `EXPLORER_LISTEN` | `0.0.0.0:8080` | Where to serve it |
| `--api HOST:PORT` | `EXPLORER_API` | `127.0.0.1:8124` | The explorer API |
| `--open always\|ready` | `EXPLORER_OPEN` | `always` | With `ready`, nobody can connect [while the node isn't ready](#several-instances) |
| `--prices URL` | `EXPLORER_PRICES` | none | A [price service](../docs/DATA.md#prices) for browsers to ask |
| `--public-url URL` | `EXPLORER_PUBLIC_URL` | none | Where people reach the site, for the picture of a shared link |

A flag wins over its variable, and an empty variable counts as none. The API may have a name, which is
looked up again every 30 seconds. `http://` before the API and a slash after it are allowed.

Without a price service the site shows no dollars. The browsers ask it themselves, so its address is one that they
can reach, with `https://` or `http://`. The server only tells them where it is, in `/config.json`, and allows it in
the site's `Content-Security-Policy`. A page served over HTTPS can't ask a plain `http://` service.

A shared link shows `og/card.jpg`, and apps such as Discord need its whole address. The server puts the
public address wherever the start page has `__SITE_URL__`, and then sends that page uncompressed (it is
small). Without one the picture's address stays relative, which most apps ignore. `web/scripts/build-card.mjs`
makes the picture.

To serve as many clients as it can, the process has to be allowed at least 2,144 open files (`ulimit -n`).
With fewer it takes fewer clients, and says so when it starts. It uses about 7 MB of memory and the size of
the site, and more while it passes on answers of the API. The compressed answers that it keeps add up to 32 MiB,
for which it needs about 40 MB, since memory comes in blocks of certain sizes.

### Several instances

A load balancer in front of several instances should send people only to those that have something to show. An
instance is ready once the node behind its API has the whole chain and its index, and the server asks the API about
that. There are two ways to tell the balancer:

- `/readyz` answers `200` or `503`, for a balancer that can ask for a path.
- With `--open ready` the server doesn't listen at all until its node is ready, for a balancer that only tries to
  connect. That of [Flux](../deploy/flux/README.md) does no more for most apps.

The server asks every second. If the node can't be reached or has no index twice in a row, the port closes again. Idle
connections and event streams end, and the browsers come back through another instance. In the meantime a request that
the lost node can't answer ends without a response instead of a `502`, and a balancer takes that as a reason to ask
another instance: HAProxy with `retry-on empty-response`, which Flux sets, and nginx by default.

A node that is only busy gets a minute for its answer. One that is some blocks behind stays in service, so a change of
the network's rules that no node knows yet can't take all instances away at once.

If no instance is ready, such as during the very first sync, nobody can reach the site with `--open ready`. With
`always` everybody can, and the pages take their data from Flux's public APIs until the node is ready.

### How it ends

The program ends with status 2 if it can't use its settings, and with 1 if it can't start or fails. On
`SIGTERM` or `SIGINT` it stops accepting clients, closes idle connections and event streams, and gives
responses under way up to 8 seconds. A second signal ends it at once.

## What it answers

Only `GET` and `HEAD`. Every response has a `Content-Security-Policy`, `X-Content-Type-Options`,
`Referrer-Policy` and `Permissions-Policy`.

| Path | Answer |
|---|---|
| `/healthz` | `200` while the process works |
| `/readyz` | `200` if the node behind the API has the whole chain and its index, else `503` |
| `/api/v1/events` | The event stream, see below |
| `/api/*` | What the API answers |
| `/config.json` | `{"prices":"..."}`, the price service that the site asks, or `null` |
| `/assets/*` | A file, `Cache-Control: public, max-age=31536000, immutable` |
| any other file | The file, to be kept for an hour |
| anything else | `index.html` with `Cache-Control: no-cache`, unless the path ends like a file's name (`404`) |

**Files.** The server reads the folder into memory when it starts, so a new build of the site needs a
restart. It leaves out names that start with a dot, and links. A file `NAME.br` or `NAME.gz` beside `NAME`
is its compressed form, which is sent to browsers that accept it. The server doesn't compress files itself.
Each form has an `ETag`, and `If-None-Match` gives `304`.

**API.** The path and the query go to the API as the browser sent them, with `If-None-Match` and the
accepted encodings. The status, body and the fields `Content-Type`, `Content-Encoding`, `Cache-Control`,
`ETag`, `Vary` and `Retry-After` come back. No other field passes in either direction. If the API can't be
reached or its answer can't be used, the status is `502`. If it takes too long, it is `504`. Both have the
API's own form of an error:

```json
{"error":{"code":"upstream_unavailable","message":"The explorer API cannot be reached."}}
```

**Compression.** The API sends plain JSON, and its list of all nodes has almost 3 MB. The server packs each
`200` answer that is JSON and has at least 1 KiB with gzip, for browsers that accept that. It leaves alone what
the API has compressed itself or marked with `no-transform`, and it never touches errors or the event stream.
A thread of its own does the packing, so nobody else waits for it. A `HEAD` gets the size of the form that a
`GET` would get.

The packed form has the API's `ETag` with `-gzip` at its end, and both forms say `Vary: Accept-Encoding`. A
browser can ask about either with `If-None-Match`. The server then asks the API about the plain one, which is
the only one that the API knows, so a `304` always rests on what the API says now.

The server keeps packed answers by their path and query, with the API's `ETag`. For the next request it asks
the API whether that version is still current. If the API says `304`, the kept answer is sent, and the API
doesn't have to make its own again. So each version is packed once, however many browsers ask for it, and none
of them gets an old one. There is a fixed amount of memory for this, and what wasn't used for the longest time
makes room for the rest. Answers with `no-store` or `private` are packed but not kept.

Many browsers may ask for the same large answer in one moment, such as after a new block. Each of them still has
its own request to the API. But once the head of an answer, or a `304`, shows that the same version is on its way
already, that request ends, and its browser gets the one on its way. So a large answer is in memory once. If it
breaks off, only the browser that asked for it first gets an error, and the server asks again for the others.

**Events.** The server has one subscription to the API, however many browsers follow. A new client gets the
last block at once and then every event. A comment every 15 seconds keeps the connections open. The server
keeps the last 64 events once for all clients, so a slow client costs no memory. One that takes nothing for
30 seconds loses its connection and can ask again. If the API's stream is lost, the clients stay connected
while the server asks for a new one, after 1 second at first and up to 30 seconds later on.

**Log.** Each response is a line on standard output. Health checks are left out.

```
2026-12-22T01:02:03Z GET /api/v1/blocks?limit=20 200 18231 4ms
```

These are the time, method, target, status, bytes of the body, and duration. Status `499` means that the
client left before it got an answer. The server never asks Linux for the address of a client, so the log
can't have one. Mind that a target can say which account somebody looked at.

## Limits

| | |
|---|---|
| Clients at once | 2,048. A new one then takes the place of the longest idle one, or waits |
| Event streams | 512, then `503` |
| Requests to the API at once | 64, and more wait for their turn |
| An answer of the API | 16 MiB, and 256 MiB for all in memory, then `503` |
| Answers waiting to be packed | 32 MiB. Others are sent plain meanwhile |
| Packed answers that are kept | 32 MiB, and 512 of them |
| Head of a request | 16 KiB and 100 fields. A request can't have a body |
| Time for the head of a request | 10 s |
| Idle connection | 75 s |
| Time to take a response | 30 s, and 1 s more for each 32 KiB |
| Client that vanished without a word | 2 minutes |
| Time for the API | 3 s to connect, 15 s between two pieces, 60 s in all |

They are in [`limits.rt`](crates/server/src/limits.rt).

## How it is built

The server waits for all connections at once with `epoll`, and gives each one that is ready a short turn.
Nothing in a turn waits, so a slow or silent client holds up nobody. Files come from memory, and the log is
written only when that needs no waiting. Two things would take too long for a turn, and each has a thread of its
own: looking up the API's name, and packing answers. The second one also has a lower priority, so a machine with
one processor still serves its clients first.

| Crate | |
|---|---|
| `ascii`, `dates` | Characters, numbers and dates of HTTP |
| `webpath` | From the path of a request to the name of a file |
| `site` | The files, their types, forms and tags |
| `request`, `response` | The head of a request, read strictly, and of a response |
| `answer`, `call` | An answer of the API, and one request to it |
| `events` | Cuts the API's stream into events, and keeps the last ones for all clients |
| `gzip`, `press` | The gzip format, and the thread that packs answers with it |
| `forms`, `shelf` | HTTP's rules for the plain and the packed form of an answer, and the packed ones that are kept |
| `sockets`, `names` | Non-blocking sockets, `epoll`, and names for connections |
| `journal`, `directory`, `settings` | The log, the API's addresses, and the options |
| `server`, `flux_explorer` | The loop, and the program |
| `gzip_trial` | A command that packs its input, to check `gzip` with other tools |

The compressor itself (DEFLATE) is a crate of the Rattle toolchain, from `examples/zlib`, under the Apache License
2.0. On a current desktop processor it packs the list of all nodes in 10 ms to a fifth of its size. That is
smaller than what zlib makes of it at its usual level. To see for yourself:

```sh
bazel build //crates/gzip_trial
trial=bazel-bin/crates/gzip_trial/gzip_trial
$trial < nodes.json | gzip -dc | cmp - nodes.json    # says nothing if they are the same
$trial 20 < nodes.json                               # the sizes and the time
```

### What is proved

The build fails unless the compiler can check these for every input:

- **The program can't panic.** That covers overflows and indexes out of bounds, whatever a client or the API
  sends. Only running out of memory could still end it, which the limits are there to prevent.
- **A path can't leave the site.** `webpath` models how a path walks through folders and proves that no path
  that it accepts ever goes above the root, or has a backslash or a control byte. And `site` proves that a
  file that it finds has exactly the name that was asked for.
- **A header can't be split.** Whatever a head quotes, in both directions, is a type whose proof says that it
  has no line's end.
- **An event keeps its number.** While an event is kept, its number leads to it, whatever else arrives. A
  client goes from number to number, so it gets each event once and in order, or loses the connection. That it
  goes on by one each time is tested and not proved.
- **A name is never given twice.** So an event of Linux for a closed connection can't reach the one that has
  its place now.
- **An answer stays within its limit,** however the API divides it into chunks.
- **What is packed can be unpacked.** For every text, a decoder that follows RFC 1951 and RFC 1952 gets exactly
  that text back. The toolchain proves this for DEFLATE, and `gzip` for the checksum and the rest of the format.
- **The packed answers stay within their memory.** `shelf` never holds more than its room, and the answer that it
  finds is always one that was put there for the same path and query.

The proofs trust the Rattle compiler's small checker and its model of Linux and x86-64. They don't say that
the server is fast, or that it answers what this page says. The tests are for that. They run the whole server
on loopback sockets against a stand-in for the API.

## What it doesn't do

- No TLS and no HTTP/2, so it needs a proxy in front of it on the public Internet.
- No limit for each client address, since it doesn't know them. The proxy has to do that.
- No answers of its own while the API is down. It asks the API each time, even about an answer that it has.
- No Brotli for the API's answers, only gzip. The build can add `.br` and `.gz` files for the site.
- No range requests. A client that asks for a part of a file gets all of it.
