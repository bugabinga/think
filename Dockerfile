# The binary is built by `mise run image`, which keeps every tool version in mise.toml.
FROM gcr.io/distroless/static-debian12:nonroot
COPY --chown=nonroot:nonroot build/image/data /data
COPY build/linux/think /think
ENV THINK_ADDR=:8080 THINK_DATA=/data
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD ["/think", "healthcheck"]
ENTRYPOINT ["/think"]
