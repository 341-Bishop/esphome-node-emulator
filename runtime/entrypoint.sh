#!/usr/bin/env bash
set -euo pipefail

# 1. Strefa czasowa z ENV TZ
if [ -n "${TZ:-}" ] && [ -f "/usr/share/zoneinfo/${TZ}" ]; then
  ln -snf "/usr/share/zoneinfo/${TZ}" /etc/localtime
  echo "${TZ}" > /etc/timezone
fi

# 2. Jeśli użytkownik zamontował własny /config/node.yaml, zachowujemy go bez nadpisywania.
#    Jeśli pliku brak, generujemy początkowy /config/node.yaml z ENV / wartości domyślnych.
if [ ! -f "/config/node.yaml" ]; then
  mkdir -p /config
  cat > /config/node.yaml <<EOF
esphome:
  name: ${NODE_NAME:-esphome-bt-proxy}
  friendly_name: "${FRIENDLY_NAME:-ESPHome Bluetooth Proxy}"
  comment: "ESPHome Docker Hardware Emulator (Bluetooth Proxy)"

host:

logger:
  level: ${LOG_LEVEL:-INFO}

api:
  port: ${API_PORT:-6053}
ota:
  - platform: esphome
    port: ${OTA_PORT:-3232}
$([ -n "${OTA_PASSWORD:-}" ] && printf '    password: "%s"\n' "${OTA_PASSWORD}" || true)
web_server:
  port: ${WEB_PORT:-8080}
  version: 3
  ota: true
  local: true

esp32_ble_tracker:
  scan_parameters:
    interval: 1100ms
    window: 1100ms
    active: ${BLE_SCAN_ACTIVE:-true}

bluetooth_proxy:
  active: true
EOF
else
  echo "[entrypoint] Wykryto istniejący /config/node.yaml — używam pliku użytkownika (zmienne ENV mają wyższy priorytet)"
fi

# 3. Wybór konkretnego dongla Bluetooth po adresie BT_ADAPTER_MAC (konfiguracja po MAC)
#    hciN może się zmieniać między restartami hosta, MAC nie — dlatego MAC jest nadrzędny.
RESOLVED_HCI="${BT_HCI_DEVICE:-hci0}"
if [ -n "${BT_ADAPTER_MAC:-}" ]; then
  TARGET_MAC="$(echo "${BT_ADAPTER_MAC}" | tr '[:lower:]' '[:upper:]')"
  MATCHED_HCI=""
  # a) sysfs (starsze jądra mają /sys/class/bluetooth/hciN/address)
  for d in /sys/class/bluetooth/hci*; do
    [ -e "$d" ] || continue
    MAC="$(cat "$d/address" 2>/dev/null | tr '[:lower:]' '[:upper:]' || true)"
    if [ "$MAC" = "$TARGET_MAC" ]; then
      MATCHED_HCI="$(basename "$d")"
      break
    fi
  done
  # b) hciconfig (nowsze jądra nie eksponują address w sysfs)
  if [ -z "${MATCHED_HCI}" ] && command -v hciconfig >/dev/null 2>&1; then
    MATCHED_HCI="$(hciconfig -a 2>/dev/null | awk -v mac="${TARGET_MAC}" '
      /^hci[0-9]+:/ { dev=$1; sub(":", "", dev) }
      toupper($0) ~ mac { print dev; exit }
    ' || true)"
  fi
  if [ -n "${MATCHED_HCI}" ]; then
    echo "[entrypoint] Dopasowano BT_ADAPTER_MAC=${TARGET_MAC} -> ${MATCHED_HCI}"
    RESOLVED_HCI="${MATCHED_HCI}"
  else
    echo "[entrypoint] UWAGA: nie znaleziono adaptera o MAC ${TARGET_MAC} — sprawdzę ponownie w serwerze"
  fi
fi

export RESOLVED_HCI

if command -v hciconfig >/dev/null 2>&1 && [ -e "/sys/class/bluetooth/${RESOLVED_HCI}" ]; then
  hciconfig "${RESOLVED_HCI}" up 2>/dev/null || true
fi

# 4. Tryb natywnej kompilacji ESPHome host: (C++)
if [ "${ESPHOME_MODE:-virtual_proxy}" = "host_compile" ]; then
  exec esphome run /config/node.yaml --device host
fi

# 5. Domyślny tryb: ESPHome Node Runtime (Native API + BlueZ BLE Proxy + Panel Webowy + OTA)
# Jeśli WEB_PORT nie jest ustawione w ENV, server.ts sam odczyta web_server.port z /config/node.yaml
if [ -n "${WEB_PORT:-}" ]; then
  export PORT="${WEB_PORT}"
fi
export CONFIG_DIR="/config"
export DATA_DIR="/data"
export NODE_ENV="${NODE_ENV:-production}"
if [ -f /app/server.js ]; then
  exec node /app/server.js
elif [ -x /app/node_modules/.bin/tsx ]; then
  exec /app/node_modules/.bin/tsx /app/server.ts
else
  echo "[entrypoint] Brak /app/server.js i tsx — obraz zbudowany niepoprawnie" >&2
  exit 1
fi
