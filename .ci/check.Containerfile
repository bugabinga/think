FROM docker.io/library/debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates chromium curl git umoci xz-utils && rm -rf /var/lib/apt/lists/*
# mise installs Node and Go from the checkout's exact version pins.
RUN curl -fsSL https://github.com/jdx/mise/releases/download/v2026.12.6/mise-v2026.12.6-linux-x64.tar.gz -o /tmp/mise.tgz \
 && echo '073b574ef96a105ce36b0a7cfd714f5f2030b4da6639a5189e08cf95d32377a8  /tmp/mise.tgz' | sha256sum -c - \
 && tar -xzf /tmp/mise.tgz -C /usr/local/bin --strip-components=2 mise/bin/mise \
 && rm /tmp/mise.tgz
