# The explorer: the built site, and the small web server that hands it out.
#
#   docker build -t flux-explorer .
FROM node:24-slim AS site
WORKDIR /explorer/web
COPY web/package.json web/package-lock.json web/.npmrc ./
RUN npm ci
COPY LICENSE ../
COPY web ./
RUN npm run build

# The server is written in Rattle, and it takes hours to build a compiler for that. So the finished program comes from
# a release of this repository, together with the licences of what it links. server/README.md says how to make one.
FROM node:24-slim AS server
ARG SERVER=server-1
ADD --checksum=sha256:98e44d23745864a8884a622ec7992e79606a8a8841787b465ebdefbb847581b7 \
    https://github.com/Sikbik/flux-explorer/releases/download/${SERVER}/flux_explorer.tar.gz /
RUN mkdir /server && tar -xzf /flux_explorer.tar.gz -C /server

FROM scratch
LABEL org.opencontainers.image.source=https://github.com/Sikbik/flux-explorer \
      org.opencontainers.image.description="A block explorer for the Flux network, fed by a fluxd-rattle node or by Flux's public APIs."
COPY --from=server /server /
COPY --from=site /explorer/web/dist /site
COPY LICENSE /licenses/
USER 65534:65534
EXPOSE 8080
ENTRYPOINT ["/flux_explorer", "--root", "/site"]
