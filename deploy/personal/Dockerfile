FROM node:24.22.1-bookworm-slim
ARG OPENCODE_VERSION=1.2.27
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates restic && rm -rf /var/lib/apt/lists/* \
    && npm install --global "opencode-ai@${OPENCODE_VERSION}" && opencode --version \
    && npm install --prefix /opt/agent-config/opencode --save-exact "@opencode-ai/plugin@${OPENCODE_VERSION}" \
    && install -d -o node -g node /workspace /backup-source /settings /history /run/assistant-auth /run/mcp-auth
WORKDIR /app
COPY deploy/personal/server.mjs deploy/personal/store.mjs deploy/personal/opencode.mjs deploy/personal/secrets.mjs deploy/personal/transcription.mjs deploy/personal/backup.mjs ./
USER node
ENV HOME=/history OPENCODE_CONFIG_ROOT=/opt/agent-config
CMD ["node", "server.mjs"]
