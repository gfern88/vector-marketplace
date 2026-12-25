FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c

ENV DEBIAN_FRONTEND=noninteractive \
    HOME=/home/vector \
    DISPLAY=:99 \
    VECTOR_SOCKET=/run/vector/chrome.sock

RUN apt-get update && apt-get install -y --no-install-recommends \
      chromium chromium-sandbox \
      xvfb x11vnc novnc websockify x11-xserver-utils \
      ca-certificates fonts-liberation fonts-noto-color-emoji \
      python3 tini \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 1000 vector \
    && useradd --uid 1000 --gid 1000 --create-home --shell /usr/sbin/nologin vector \
    && install -d -o 1000 -g 1000 /data/chromium /run/vector /opt/marketplace/Extension \
      /home/vector/.config /etc/chromium/native-messaging-hosts

COPY Extension/ /opt/marketplace/Extension/
COPY Web/platform/theme.css Web/platform/familjen-grotesk.woff2 Web/platform/Familjen-OFL.txt Web/platform/companion.css /opt/marketplace/Extension/
RUN sed -i 's|</head>|<link rel="stylesheet" href="theme.css"><link rel="stylesheet" href="companion.css"></head>|' /opt/marketplace/Extension/popup.html
COPY apps/native-host/linux-extension/background.js /opt/marketplace/Extension/background.js
COPY apps/native-host/vector_native_host.py /usr/local/bin/vector-native-host
COPY docker/browser/com.vector.marketplace.json /etc/chromium/native-messaging-hosts/com.vector.marketplace.json
COPY docker/browser/entrypoint.sh /usr/local/bin/vector-browser-entrypoint

RUN chmod 0755 /usr/local/bin/vector-native-host /usr/local/bin/vector-browser-entrypoint \
    && chmod 0644 /etc/chromium/native-messaging-hosts/com.vector.marketplace.json \
    && chown -R 1000:1000 /data/chromium /run/vector /home/vector

# The Linux companion only supports an explicit, find-only search request.
RUN sed -i 's/on this Mac/on this Linux host/g; s/the desktop app and Chrome/the local preview and Chromium/g; s/Marketplace AI reads visible Marketplace listings, photos, controls, and relevant conversation text for the tasks you enable. It sends this data to the Marketplace AI app on this Linux host and, when needed, your selected AI provider. Marketplace AI has no cloud backend and does not sell data./This Linux preview can search visible Marketplace listings only after you choose Connect Marketplace. It returns visible card details, prices and links. You can schedule repeat searches and opt in to AI reviews with up to three listing photos. It never contacts sellers or publishes listings./' /opt/marketplace/Extension/popup.html

USER 1000:1000
WORKDIR /home/vector
EXPOSE 6080
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/vector-browser-entrypoint"]
