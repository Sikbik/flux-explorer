# The explorer's web server and the built site, and nothing else. deploy/build.sh prepares the
# build context: the Rattle toolchain that builds the server is not part of any public image.
FROM scratch
COPY flux_explorer /flux_explorer
COPY site /site
COPY licenses /licenses
USER 65534:65534
EXPOSE 8080
ENTRYPOINT ["/flux_explorer", "--root", "/site"]
