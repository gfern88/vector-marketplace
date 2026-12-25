ARG BROWSER_IMAGE=vector-browser:local
ARG API_IMAGE=vector-api:local
FROM ${BROWSER_IMAGE} AS browser
FROM ${API_IMAGE}
COPY --from=browser /usr/share/novnc/core build/novnc/core
COPY --from=browser /usr/share/novnc/vendor build/novnc/vendor
COPY Web/platform Web/platform
COPY apps/platform apps/platform
ENV PORT=3100
CMD ["node","apps/platform/server.ts"]
