FROM node:24.22.1-bookworm-slim
ARG OPENCODE_VERSION=1.2.27
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates restic && rm -rf /var/lib/apt/lists/* \
    && npm install --global "opencode-ai@${OPENCODE_VERSION}" && opencode --version \
    && install -d -o node -g node /workspace /backup-source /settings /history /run/assistant-auth /run/mcp-auth
WORKDIR /app
COPY deploy/personal/*.mjs ./
USER node
ENV HOME=/history
CMD ["node", "server.mjs"]
