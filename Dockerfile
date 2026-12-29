# syntax=docker/dockerfile:1
# ESPHome Node Emulator 2026.12.1 — obraz wieloarchitekturowy (amd64 / arm64)

# ---------- 1. Build frontendu (React/Vite) + bundla serwera (esbuild) ----------
FROM node:22-bookworm-slim AS builder
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# ---------- 2. Runtime ----------
FROM node:22-bookworm-slim AS runtime

# bluez = hciconfig (entrypoint) + narzędzia HCI; python3 dla mostka bleak/zeroconf
# libdbus-1-3 + dbus = komunikacja z systemowym D-Busem hosta (/var/run/dbus)
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      bluez python3 python3-venv dbus tzdata ca-certificates \
 && rm -rf /var/lib/apt/lists/*

ARG WITH_ESPHOME=0
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY runtime/requirements.txt runtime/requirements-esphome.txt ./runtime/
RUN python3 -m venv /opt/venv \
 && /opt/venv/bin/pip install --no-cache-dir -r runtime/requirements.txt \
 && if [ "$WITH_ESPHOME" = "1" ]; then /opt/venv/bin/pip install --no-cache-dir -r runtime/requirements-esphome.txt; fi

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.js ./server.js
COPY runtime ./runtime
COPY config ./config
RUN chmod +x runtime/entrypoint.sh && mkdir -p /config /data

ENV NODE_ENV=production \
    CONFIG_DIR=/config \
    DATA_DIR=/data \
    PORT=8080 \
    TZ=Europe/Warsaw

EXPOSE 6053/tcp 3232/tcp 8080/tcp

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/app/runtime/entrypoint.sh"]
