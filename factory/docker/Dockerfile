# The factory as a service (E6.3): one container that runs `node factory/bin/serve.mjs` around the clock.
# Build it from the root of a project the factory is installed in:
#   docker build -f factory/docker/Dockerfile -t factory .
# Run it with the service account's credentials as secrets, never baked into the image:
#   docker run -d --restart unless-stopped -p 8080:8080 \
#     -e FACTORY_REPO=https://github.com/<owner>/<repo>.git -e GH_TOKEN -e ANTHROPIC_API_KEY -e FACTORY_WEBHOOK_SECRET \
#     -v factory-work:/work factory
# The volume keeps the checkout, its job records and its memory across restarts.
FROM node:20-bookworm-slim

# git for the checkout and worktrees, gh for GitHub, and the agent CLI the headless orchestrator starts.
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates curl gnupg \
 && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli-archive-keyring.gpg \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
 && apt-get update && apt-get install -y --no-install-recommends gh \
 && rm -rf /var/lib/apt/lists/* \
 && npm install -g @anthropic-ai/claude-code

# Not root: the agents run commands in the checkout, and a breakout should not own the container.
RUN useradd --create-home factory && mkdir /work && chown factory /work
USER factory
WORKDIR /work
COPY --chown=factory factory/docker/entrypoint.sh /usr/local/bin/factory-entrypoint
EXPOSE 8080
ENTRYPOINT ["sh", "/usr/local/bin/factory-entrypoint"]
