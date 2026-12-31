# ESPHome Node Emulator

Emulator węzła ESPHome w kontenerze Docker — udaje sprzętowe ESP32 z **Bluetooth Proxy**,
więc maszynę z Linuxem i adapterem BLE (np. serwer domowy) można podpiąć do Home Assistanta
jako proxy Bluetooth. Zawiera też panel webowy węzła, Native API (TCP 6053), OTA (TCP 3232 + `/update`),
mDNS (`_esphomelib._tcp`) i mostek BlueZ (skan BLE + GATT + reklamy dla HA).

Wersja: **2026.12.1** (schemat `YYYY.M.P`, historia w [CHANGELOG.md](CHANGELOG.md)).
Instrukcja uruchomienia z gotowego obrazu (z przykładowym `compose.yaml`, podłączeniem HA i
rozwiązywaniem problemów): [docs/GUIDE.md](docs/GUIDE.md).

## Jak to działa

- `server.ts` — serwer Express + wirtualny węzeł ESPHome: protokół Native API (VarUint + Protobuf,
  bez szyfrowania; w tym `bluetooth_proxy` v3: surowe reklamy, stan skanera, GATT relay), serwer OTA (3232),
  panel webowy (SSE na żywo), opcjonalne logowanie i hasło OTA.
- `runtime/ble_bridge.py` — proces Pythona (bleak + zeroconf): skanuje prawdziwe reklamy BLE na
  wskazanym adapterze HCI, obsługuje GATT connect/disconnect, rejestruje mDNS `_esphomelib._tcp.local.`.
- `runtime/entrypoint.sh` — generuje `/config/node.yaml` z ENV (jeśli pliku nie ma), wybiera adapter
  po `BT_ADAPTER_MAC`, podnosi interfejs HCI, uruchamia serwer.
- `src/` + `dist/` — panel webowy (React + Vite + Tailwind), budowany do statyków.

Brak fałszywych urządzeń: panel i API pokazują wyłącznie to, co faktycznie zaobserwowano na hoście.

## Szybki start (Docker Compose)

```bash
cp .env.example .env      # opcjonalnie: nadpisz NODE_NAME, WEB_AUTH_*, OTA_PASSWORD
docker compose up -d
```

albo obraz z GHCR:

```bash
docker pull ghcr.io/341-bishop/esphome-node-emulator:latest
```

Build lokalny:

```bash
docker build -t esphome-node-emulator:2026.12.1 .
```

Wymagania na hoście: adapter Bluetooth (np. `hci0`), dostęp do `/var/run/dbus` i
`/sys/class/bluetooth` (montowane w compose). `network_mode: host` potrzebny dla mDNS.

## Porty

| Port | Usługa |
|------|--------|
| 6053/tcp | ESPHome Native API (Home Assistant) — bez szyfrowania |
| 3232/tcp | ESPHome native OTA |
| 8080/tcp | panel webowy + Web OTA `POST /update` |

## Konfiguracja

Priorytet: **ENV (niepuste) > `/config/node.yaml` > wartości domyślne**. Pełna lista zmiennych
w [.env.example](.env.example). Najważniejsze:

| Zmienna | Domyślnie | Opis |
|---------|-----------|------|
| `NODE_NAME` / `FRIENDLY_NAME` | `esphome-bt-proxy` / `ESPHome Bluetooth Proxy` | tożsamość węzła |
| `BT_ADAPTER_MAC` / `BT_HCI_DEVICE` | — / `hci0` | wybór adaptera — **MAC nadrzędny**, `hciN` wyliczany z MAC; `BT_HCI_DEVICE` to fallback |
| `API_PORT` / `OTA_PORT` / `WEB_PORT` | `6053` / `3232` / `8080` | porty |
| `OTA_PASSWORD` | puste | hasło dla `/update` i OTA (opcjonalne) |
| `WEB_AUTH_USER` / `WEB_AUTH_PASSWORD` | puste | logowanie do panelu (oba pola wymagane) |
| `OTA_ALLOW_UNAUTHENTICATED` | `false` | świadoma zgoda na otwarte Web OTA |
| `BLE_ACTIVE_CONNECTIONS` | `5` | limit równoległych połączeń GATT |
| `ENABLE_MDNS` | `true` | rejestracja `_esphomelib._tcp` (+ `_esphome-node._tcp` dla listy węzłów) |
| `ENABLE_PEER_DISCOVERY` | `true` | nasłuch innych węzłów emulatora (mDNS) — lista „Inne węzły” w panelu |
| `ESPHOME_MODE` | `virtual_proxy` | `host_compile` = natywny `esphome run --device host` (obraz z `WITH_ESPHOME=1`) |

## Bezpieczeństwo

- **Zero sekretów w kodzie** — brak kluczy Gemini/API, brak telemetrii, brak ruchu wychodzącego.
  (Projekt wygenerowany w Google AI Studio pierwotnie zawierał zależność `@google/genai` i flagę
  `MAJOR_CAPABILITY_SERVER_SIDE_GEMINI_API` — usunięte, kod nigdy z nich nie korzystał.)
- **Web OTA `/update` domyślnie zablokowane (403)**, gdy nie ustawiono ani logowania panelu,
  ani `OTA_PASSWORD`. Upload YAML nadpisuje `/config/node.yaml` — to celowa, chroniona operacja.
- **Panel**: sesje Bearer w pamięci (losowe 32 B, TTL 24 h), limit 10 nieudanych logowań / 5 min
  per adres gniazda (bez `trust proxy`, więc `X-Forwarded-For` nie oszuka licznika), porównania
  hasła w stałym czasie (SHA-256 + `timingSafeEqual`).
- **Native API (6053)** nie ma uwierzytelniania (jak w ESPHome bez `encryption`) — trzymaj port
  w sieci zaufanej / za firewallem. Szyfrowanie Noise nie jest obsługiwane w `virtual_proxy`.
- **Limity pamięci**: ramki Native API ≤ 1 MiB (bufor ≤ 2 MiB), OTA ≤ 32 MiB, timeout gniazda OTA 120 s.
- **Minimalne uprawnienia**: compose daje tylko `NET_ADMIN` + `NET_RAW` (bez `SYS_ADMIN`).
- Zdjęcia/pliki z OTA zapisywane są w `/data/ota` po sanityzacji nazwy (`basename` + `[a-zA-Z0-9._-]`)
  i sprawdzeniu ścieżki — escape poza katalog niemożliwy.

## Pochodzenie

Szkielet aplikacji powstał w Google AI Studio (React + Vite + Express), następnie przeszedł
przegląd bezpieczeństwa, porządki zależności i pakowanie w obraz Docker (2026.12.1).
