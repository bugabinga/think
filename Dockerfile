# The binary is built by `mise run image`, which keeps every tool version in mise.toml.
FROM gcr.io/distroless/static-debian12:nonroot@sha256:afa5c872c891853ca7fcf1f12c3edb23f7eeef36189728842dd51042ff57f7ab
COPY --chown=nonroot:nonroot build/image/data /data
COPY build/linux/think /think
ENV THINK_ADDR=:8080 THINK_DATA=/data
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD ["/think", "healthcheck"]
ENTRYPOINT ["/think"]
