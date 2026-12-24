FROM docker:cli@sha256:cc8dfc3346c62e18fef4a763004e6a4a09edbe23c2796b5a531bc416fea27439 AS cli
FROM python:3.13-slim-bookworm@sha256:e7eb637a371cde6969075753238611dfda78dc9eeea4b5790708ebf4f1addee7
COPY --from=cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/lib/docker/cli-plugins/docker-compose
RUN install -d -m 0750 -o 1000 -g 1000 /run/control && docker compose version
WORKDIR /app
COPY apps/provisioner/server.py apps/provisioner/server.py
COPY compose.workspace.yaml ./
COPY docker/browser/seccomp.json docker/browser/seccomp.json
ENV HOME=/tmp
USER 1000:1000
CMD ["python3","-B","apps/provisioner/server.py"]
