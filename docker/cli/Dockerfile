FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git && rm -rf /var/lib/apt/lists/* \
    && npm install -g --no-audit --no-fund @openai/codex@0.180.0 @anthropic-ai/claude-code@2.1.358 \
    && codex --version && claude --version && install -d -m 0700 -o node -g node /sessions
ENV HOME=/sessions CODEX_HOME=/sessions/codex CLAUDE_CONFIG_DIR=/sessions/claude DISABLE_AUTOUPDATER=1
WORKDIR /app
COPY apps/cli /app
USER node
CMD ["node","server.mjs"]
