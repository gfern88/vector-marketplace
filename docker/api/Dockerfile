FROM python:3.13-slim-bookworm@sha256:e7eb637a371cde6969075753238611dfda78dc9eeea4b5790708ebf4f1addee7 AS web
WORKDIR /src
COPY Template.html build.py ./
COPY Web Web
COPY Extension Extension
RUN python3 build.py --linux

FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && \
    install -d -m 0700 -o node -g node /run/vector /data
COPY apps/api apps/api
COPY packages packages
COPY --from=web /src/build/linux/web build/linux/web
USER node
ENV HOST=0.0.0.0 PORT=3000 VECTOR_DATA_DIR=/data VECTOR_SOCKET=/run/vector/chrome.sock
CMD ["node", "apps/api/server.ts"]
