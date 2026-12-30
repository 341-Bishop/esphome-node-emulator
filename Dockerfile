# syntax=docker/dockerfile:1
# ESPHome Node Emulator — obraz wieloarchitekturowy (amd64 / arm64 / arm/v7)

# ---------- 1. Build frontendu (React/Vite) + bundla serwera (esbuild, z expressem w środku) ----------
FROM node:22-bookworm-slim AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# ---------- 2. Runtime ----------
FROM node:22-bookworm-slim AS runtime
ARG TARGETARCH

# bluez = hciconfig/bluetoothctl (wybór adaptera po MAC) + narzędzia HCI; python3 dla mostka bleak/zeroconf.
# Bez pakietu dbus — dbus-fast rozmawia bezpośrednio z systemowym socketem hosta (/var/run/dbus).
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      bluez python3 python3-venv tzdata ca-certificates \
 && rm -rf /var/lib/apt/lists/*

ARG WITH_ESPHOME=0
WORKDIR /app
# Runtime nie potrzebuje node_modules: server.js to bundle z esbuildem (express w środku),
# frontend jest w dist/. Dlatego nie robimy tu `npm ci`.
COPY runtime/requirements.txt runtime/requirements-esphome.txt ./runtime/
ENV PIP_DISABLE_PIP_VERSION_CHECK=1
# dbus-fast nie publikuje wheeli dla linux/arm/v7 (Raspberry Pi 32-bit) — na TARGETARCH=arm
# kompilujemy je ze źródeł (Cython), więc na czas pip install dokładamy build-essential + python3-dev
# i usuwamy je po instalacji venva. Na koniec z venva znika pip/setuptools (zbędne w runtime).
RUN if [ "$TARGETARCH" = "arm" ]; then \
      apt-get update && apt-get install -y --no-install-recommends build-essential python3-dev \
      && rm -rf /var/lib/apt/lists/*; \
    fi \
 && python3 -m venv /opt/venv \
 && /opt/venv/bin/pip install --no-cache-dir -r runtime/requirements.txt \
 && if [ "$WITH_ESPHOME" = "1" ]; then /opt/venv/bin/pip install --no-cache-dir -r runtime/requirements-esphome.txt; fi \
 && rm -rf /opt/venv/lib/python3*/site-packages/pip /opt/venv/lib/python3*/site-packages/pip-*.dist-info \
           /opt/venv/lib/python3*/site-packages/setuptools /opt/venv/lib/python3*/site-packages/setuptools-*.dist-info \
           /opt/venv/lib/python3*/site-packages/pkg_resources /opt/venv/lib/python3*/site-packages/_distutils_hack \
           /opt/venv/lib/python3*/site-packages/distutils-precedence.pth \
           /opt/venv/bin/pip /opt/venv/bin/pip3 /opt/venv/bin/pip3.* \
 && if [ "$TARGETARCH" = "arm" ]; then \
      apt-get purge -y --auto-remove build-essential python3-dev \
      && rm -rf /var/lib/apt/lists/*; \
    fi

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.js ./server.js
COPY runtime ./runtime
COPY config ./config
# Sprzątanie: npm/npx/corepack w runtime zbędne (startuje `node /app/server.js`), a dokumentacja
# i locale tylko ważą (obraz schudł o ~100 MB względem 2026.12.5).
RUN chmod +x runtime/entrypoint.sh && mkdir -p /config /data \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /usr/local/bin/yarn /usr/local/bin/yarnpkg \
           /usr/share/doc /usr/share/man /usr/share/locale /usr/share/info \
           /root/.npm /root/.cache /tmp/*

ENV NODE_ENV=production \
    CONFIG_DIR=/config \
    DATA_DIR=/data \
    PORT=8080 \
    TZ=Europe/Warsaw

EXPOSE 6053/tcp 3232/tcp 8080/tcp

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "const p=process.env.WEB_PORT||process.env.PORT||8080;fetch('http://127.0.0.1:'+p+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/app/runtime/entrypoint.sh"]
