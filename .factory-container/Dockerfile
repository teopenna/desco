# Node 22.18+ is required by Karkhana; its own image still ships Node 20.
FROM node:24-trixie-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git jq less procps \
 && rm -rf /var/lib/apt/lists/*

# Debian's gh is too old for some of the calls Karkhana makes.
ARG GH_VERSION=2.108.0
RUN cd /tmp && f="gh_${GH_VERSION}_linux_$(dpkg --print-architecture).deb" \
 && url="https://github.com/cli/cli/releases/download/v${GH_VERSION}" \
 && curl -fsSLO "$url/$f" && curl -fsSL "$url/gh_${GH_VERSION}_checksums.txt" | grep " $f\$" | sha256sum -c - \
 && dpkg -i "$f" && rm "$f"

COPY --from=ghcr.io/astral-sh/uv:0.14.0 /uv /uvx /usr/local/bin/

# Python goes in the image: the running container cannot download it.
ARG PYTHON_VERSION=3.15
ENV UV_PYTHON_INSTALL_DIR=/opt/python UV_PYTHON_DOWNLOADS=manual UV_LINK_MODE=copy
RUN uv python install ${PYTHON_VERSION}

ARG CLAUDE_CODE_VERSION=latest
RUN npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}

# Rules the agents cannot edit: they apply before any user or project setting.
COPY managed-settings.json /etc/claude-code/managed-settings.json
COPY bin/ /usr/local/bin/
RUN chmod 755 /usr/local/bin/factory-* /usr/local/bin/gh /usr/local/bin/git-credential-agent-token \
 && git config --system credential.https://github.com.helper /usr/local/bin/git-credential-agent-token \
 && git config --system commit.gpgsign false \
 && mkdir -p /work /home/node/.claude /home/node/.cache \
 && chown -R node:node /work /home/node

USER node
WORKDIR /work
ENTRYPOINT ["factory-entrypoint"]
