FROM mcr.microsoft.com/devcontainers/base:bookworm

ARG NODE_VERSION=24.22.3
ARG JDK_VERSION=17.0.21.1+2

ENV JAVA_HOME=/opt/java/openjdk \
    PATH=/opt/node/bin:/opt/java/openjdk/bin:${PATH} \
    PLAYWRIGHT_BROWSERS_PATH=/home/vscode/.cache/ms-playwright

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl git iproute2 iptables util-linux procps \
    && rm -rf /var/lib/apt/lists/* \
    && curl -fsSL "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-x64.tar.xz" -o /tmp/node.tar.xz \
    && mkdir -p /opt/node \
    && tar -xJf /tmp/node.tar.xz --strip-components=1 -C /opt/node \
    && rm /tmp/node.tar.xz \
    && curl -fsSL "https://api.adoptium.net/v3/binary/version/jdk-${JDK_VERSION}/linux/x64/jdk/hotspot/normal/eclipse" -o /tmp/jdk.tar.gz \
    && mkdir -p /opt/java/openjdk \
    && tar -xzf /tmp/jdk.tar.gz --strip-components=1 -C /opt/java/openjdk \
    && rm /tmp/jdk.tar.gz

COPY package.json package-lock.json /tmp/playhelmer-deps/
RUN cd /tmp/playhelmer-deps \
    && npm ci \
    && npx playwright install-deps chromium \
    && rm -rf /tmp/playhelmer-deps

WORKDIR /workspaces/playhelmer
