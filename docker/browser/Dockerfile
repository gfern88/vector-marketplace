FROM debian:bookworm-slim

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
COPY apps/native-host/vector_native_host.py /usr/local/bin/vector-native-host
COPY docker/browser/com.vector.marketplace.json /etc/chromium/native-messaging-hosts/com.vector.marketplace.json
COPY docker/browser/entrypoint.sh /usr/local/bin/vector-browser-entrypoint

RUN chmod 0755 /usr/local/bin/vector-native-host /usr/local/bin/vector-browser-entrypoint \
    && chmod 0644 /etc/chromium/native-messaging-hosts/com.vector.marketplace.json \
    && chown -R 1000:1000 /data/chromium /run/vector /home/vector

USER 1000:1000
WORKDIR /home/vector
EXPOSE 6080
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/vector-browser-entrypoint"]
