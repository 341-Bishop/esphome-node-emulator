# Changelog

Wszystkie istotne zmiany w tym projekcie będą udokumentowane w tym pliku.

Format oparty na [Keep a Changelog](https://keepachangelog.com/pl/1.1.0/),
wersjonowanie: `YYYY.M.P` (rok.miesiąc.patch).

## [2026.12.8] — 2026-12-31

### Added
- **Lista „Inne węzły" w panelu (mDNS, bez pingów i cyklicznego HTTP).** Każdy węzeł ogłasza obok
  `_esphomelib._tcp` drugą, własną usługę `_esphome-node._tcp.local` (TXT: `name`, `friendly`,
  `web`, `api`, `version`) — dzięki temu inne nody znają **port panelu web** (zawsze bywa inny).
  Mostek nasłuchuje tej usługi przez istniejący zeroconf: jedno zapytanie przy starcie, potem tylko
  odbiera anonse, które sieć i tak widzi (każdy węzeł odświeża swój wpis przed TTL; zniknięcie wpisu
  = węzeł zniknął). Panel: sekcja „Inne węzły" w sidebarze — nazwa + `ip:port`, klik otwiera panel
  w nowej karcie. Własny węzeł odfiltrowany. Wyłącznik: `ENABLE_PEER_DISCOVERY=false`.
- `/api/status`: pola `peers[]` i `peerDiscoveryEnabled`.

### Uwaga
- Nazwa typu usługi w mDNS ma limit 15 znaków (zeroconf wymusza) — stąd `_esphome-node._tcp`
  zamiast dłuższego `_esphome-node-panel._tcp`.

## [2026.12.7] — 2026-12-31

### Fixed
- **`REMOTE_CACHING` w `bluetooth_proxy_feature_flags` (115 → 119)** — bez tej flagi dzisiejsze HA
  (aioesphomeapi 46+/bleak_esphome 4.x) odmawia łączenia się przez proxy komunikatem
  „ESPHome device does not support REMOTE_CACHING feature" (dotknęło integracji `ld2410_ble`:
  `binary_sensor.*_motion` unavailable). aioesphomeapi wymaga flagi do wysyłania żądań
  `CONNECT_V3_WITH_CACHE` (4) / `CONNECT_V3_WITHOUT_CACHE` (5) — nasz mostek obsługiwał oba typy
  od 2026.12.5; cache usług trzyma HA po swojej stronie, a notyfikacje (po fladze) HA włącza przez
  zapis deskryptora CCCD, który już obsługujemy (77→83).

## [2026.12.6] — 2026-12-30

### Changed
- **Odchudzenie obrazu (564 → ~465 MB rozpakowany, pobranie ~-20 MB)** — bez zmian w działaniu:
  - `react`, `react-dom`, `lucide-react` (i `express`) przeniesione do `devDependencies` — frontend
    jest już zbundlowany w `dist/`, a `express` wbudowany w `server.js` (esbuild z bannerem
    `createRequire` dla dynamicznych require z CJS; `vite` zostaje external dla trybu dev);
  - w runtime **zero `node_modules` i zero `npm ci`** — `/app` schudło z 57 MB do ~1,6 MB;
  - z venva usunięte `pip`, `setuptools`, `pkg_resources` (35 → ~10 MB);
  - z obrazu usunięte `npm`/`npx`/`corepack`/`yarn`, `/usr/share/doc|man|locale|info`, pakiet
    `dbus` (bleak rozmawia z socketem hosta przez dbus-fast); entrypoint uruchamia wyłącznie
    `node /app/server.js` (fallback tsx usunięty — prod nie ma tsx).

## [2026.12.5] — 2026-12-30

### Fixed
- **Home Assistant w końcu korzysta z proxy (protokół Native API bluetooth_proxy doprowadzony do stanu
  zgodnego z `api.proto`):**
  - reklamy idą teraz jako `BluetoothLERawAdvertisementsResponse` (93) z surowymi danymi AD
    (flags/nazwa/UUID/manufacturer/service data rekonstruowane w mostku) — poprzednio wysyłaliśmy
    przestarzały `BluetoothLEAdvertisementResponse` (67), którego dzisiejszy HA (bleak_esphome) nie używa;
  - po subskrypcji (66) natychmiast wysyłamy `BluetoothScannerStateResponse` (126, stan RUNNING + tryb) —
    bez tego HA ponawiał subskrypcję co minutę („No scanner state received…") i nie uznawał skanera;
    obsłużony też `BluetoothScannerSetModeRequest` (127, aktywny/pasywny);
  - `SubscribeBluetoothConnectionsFreeRequest` (80) → `BluetoothConnectionsFreeResponse` (81)
    (wcześniej wysyłaliśmy przypadkową ramkę 77 na subskrypcję reklam);
  - **GATT przez proxy**: connect/disconnect (68→69), get services (70→71+72), read (73→74),
    write (75→83), read/write descriptor (76/77), notify (78→84 + dane 79), clear cache (88),
    błędy (82) — obsługiwane w mostku przez bleak (pauza skanowania na czas łączenia, bo BlueZ
    zwraca wtedy `InProgress`);
  - `bluetooth_proxy_feature_flags` = 115 (PASSIVE_SCAN | ACTIVE_CONNECTIONS | CACHE_CLEARING |
    RAW_ADVERTISEMENTS | STATE_AND_MODE) — bez PAIRING/REMOTE_CACHING, których nie realizujemy.
- **DeviceInfoResponse z poprawną numeracją pól:** `friendly_name` (13), `manufacturer` (12),
  `project_name/project_version` (8/9), `webserver_port` (10), `bluetooth_mac_address` (18).
  Wcześniej pola były przesunięte, a `pbString(16, 'ESPHome Docker')` trafiał w `suggested_area` —
  stąd HA proponował (i tworzył) obszar „ESPHome Docker" i ignorował wpisywaną nazwę.
  Teraz obszar jest opcjonalny: `SUGGESTED_AREA` (puste = brak propozycji).
- Panel GATT: „Połącz GATT" działa także gdy skaner pracuje (mostek pauzuje skan na czas łączenia).
- Tryb PASYWNY żądany przez HA (`BluetoothScannerSetModeRequest`): bleak/BlueZ nie umie skanu
  pasywnego bez `or_patterns`, więc skanujemy zawsze aktywnie, a HA dostaje w stanie tryb, o który
  prosiło (koniec z błędem „passive scanning mode requires bluez or_patterns").

### Changed
- Panel: wiersz konfiguracji „Obszar HA (SUGGESTED_AREA)"; podpowiedź przy przycisku GATT,
  że to ręczny test (HA łączy się przez protokół Native API).

## [2026.12.4] — 2026-12-30

### Added
- **Wsparcie `linux/arm/v7` (Raspberry Pi 3 / HyperBian 32-bit)** — workflow buduje obraz także dla
  tej platformy; wcześniej obraz miał tylko amd64/arm64 i Portainer na HyperBianie zwracał
  `no matching manifest for linux/arm/v7 in the manifest list entries`.
  `dbus-fast` nie publikuje wheeli dla armv7, więc Dockerfile przy `TARGETARCH=arm` na czas
  `pip install` dokłada `build-essential` + `python3-dev` (kompilacja Cythona ze źródeł),
  a po utworzeniu venva je usuwa (`apt-get purge --auto-remove`).

## [2026.12.3] — 2026-12-29

### Fixed
- **Kursor na klikalnych elementach:** Tailwind v4 (preflight) ustawia `button` na `cursor: default` —
  w `index.css` przywrócona rączka dla `button:not(:disabled)`, `[role=button]`, `summary`, `label[for]`,
  `select`; dla `disabled`/`aria-disabled` — `not-allowed`.
- **Konfiguracja adaptera tylko po MAC (nadrzędna):** `BT_ADAPTER_MAC` wybiera dongle niezależnie od
  `hciN` (interfejs wyliczany z MAC: sysfs -> `hciconfig` -> `bluetoothctl`, w entrypoint i w serwerze);
  `BT_HCI_DEVICE` to wyłącznie fallback, gdy MAC nie jest ustawiony (panel pokazuje `hciN` informacyjnie).
  `POST /api/ble/rescan` restartuje mostek, jeśli adapter pojawi się po starcie.
- **Zły/zmyślony MAC w panelu:** usunięto syntetyczny pseudo-MAC (`02:…` z hasha `NODE_NAME`), który
  pojawiał się, gdy `/sys/class/bluetooth/hciN/address` nie istnieje (nowsze jądra go nie eksponują).
  MAC jest teraz realny — z `hciconfig` (`BD Address`) / `bluetoothctl list`; gdy nieustalony, panel
  pokazuje `—`, a nie wymyślony adres (można wtedy skopiować właściwy MAC z tabeli adapterów).
- **Uptime w Home Assistant:** stan sensorów (`node_uptime`, `host_free_ram`) jest teraz wysyłany
  cyklicznie co 10 s do subskrybentów Native API (wcześniej tylko raz — przy subskrypcji — więc encja
  w HA stała w miejscu). Panel: etykieta „Czas pracy węzła (od startu kontenera)" + osobno
  „Host (serwer)" (uptime hosta, `os.uptime()`).
- **Mostek BlueZ na hostach z AppArmorem:** komunikat „An AppArmor policy prevents this sender…"
  z D-Busa był nieczytelny — log podpowiada teraz `security_opt: ["apparmor=unconfined"]`
  (w `GUIDE.md` wiersz troubleshootingu). Usunięty też `DeprecationWarning` bleak
  (`adapter=` -> `bluez={"adapter": ...}`, z fallbackiem dla starszych wersji bleak).
- **Kontener „unhealthy" mimo działającego panelu:** `HEALTHCHECK` czytał wyłącznie `PORT`
  (=8080 z ENV obrazu), a panel słuchał na `WEB_PORT` (np. 8090) — healthcheck dostawał 404/ECONNREFUSED.
  Teraz priorytet ma `WEB_PORT` (fallback: `PORT`, potem 8080).

### Changed
- **Tabela wykrytych urządzeń BLE (Bluetooth Proxy):** kolejność wierszy już nie „skacze" przy każdym
  zdarzeniu SSE — domyślnie stabilne sortowanie po nazwie, a sortowanie włącza się kliknięciem nagłówka
  kolumny (Urządzenie / MAC / Producent / RSSI / Pakiety / GATT, przełączanie asc/desc, strzałka).
  Wcześniej auto-sort po RSSI przestawiał wiersze za każdą zmianą sygnału lub licznika pakietów.
- **Favicon** z motywem Bluetooth (`public/favicon.svg`, run w kręgu na ciemnym tle) + `<link rel="icon">`
  w `index.html`.
- Log subskrypcji reklam BLE nie spamuje już co kilkadziesiąt sekund — „Klient … zasubskrybował reklamy
  Bluetooth Proxy" tylko przy pierwszej subskrypcji na danym połączeniu (HA ponawia je cyklicznie).

## [2026.12.2] — 2026-12-29

### Fixed
- **Zajęty port panelu (`EADDRINUSE 0.0.0.0:8080`) kończył się nieobsłużonym błędem Node
  i pętlą restartów kontenera.** Teraz serwer łapie błąd `listen`, loguje czytelny komunikat
  („Nie można otworzyć portu panelu … Zmień WEB_PORT w ENV lub zwolnij port”) i kończy pracę
  z kodem 1. Domyślny port 8080 często koliduje na hostach z `network_mode: host` — w takim
  przypadku ustaw `WEB_PORT` na wolny port.
- `docs/GUIDE.md`: wiersz w rozwiązywaniu problemów dla `EADDRINUSE` + przypomnienie, że bez
  montaży `/var/run/dbus` i `/sys/class/bluetooth` węzeł nie zobaczy adaptera BLE.

## [2026.12.1] — 2026-12-29

### Added
- **Dockerfile** (multi-stage: node:22-bookworm-slim + Python venv z bleak/dbus-fast/zeroconf)
  — wcześniej repozytorium miało workflow `build-docker-image.yml` i `docker compose up`,
  ale brakowało misma Dockerfile. Obraz zawiera HEALTHCHECK na `/api/health`.
- Skrypt `build:server` (esbuild → `server.js`) — runtime nie wymaga już `tsx` ani Vite;
  entrypoint uruchamia `node /app/server.js` (fallback: `tsx server.ts` w trybie dev).
- `runtime/requirements-esphome.txt` — ciężki `esphome` przeniesiony za `ARG WITH_ESPHOME=1`
  (tylko dla `ESPHOME_MODE=host_compile`); domyślny obraz jest lżejszy.
- `OTA_ALLOW_UNAUTHENTICATED` (domyślnie `false`) — odblokowanie Web OTA bez auth świadomie.
- `APP_VERSION` = `2026.12.1` w `server.ts` i `runtime/ble_bridge.py` (mDNS `version` /
  `project_version`), package.json, metadata.json.
- `README.md` i `CHANGELOG.md` (AGENTS.md zostaje lokalnie, poza repozytorium).
- `docs/GUIDE.md` — przewodnik uruchomienia z gotowego obrazu GHCR: przykładowy `compose.yaml`,
  `docker run`, podłączenie do Home Assistanta, tabela ENV, rozwiązywanie problemów.

### Security
- **Usunięto `@google/genai` i flagę `MAJOR_CAPABILITY_SERVER_SIDE_GEMINI_API`** (szczątki
  AI Studio; kod nigdy nie importował SDK). Usunięto też nieużywane `dotenv` i `jszip`.
- **Audyt kodu: brak kluczy/tokenów w repo, brak ruchu wychodzącego** — jedyny zewnętrzny URL
  to Google Fonts w `index.html` (ładowane przez przeglądarkę).
- **`/update` (Web OTA) domyślnie zamyka się z 403**, gdy ani Panel auth, ani `OTA_PASSWORD`
  nie są skonfigurowane (wcześniej: anonimowy zapis pliku i nadpisanie `/config/node.yaml`).
- **Usunięto `app.set('trust proxy', 1)`** i kluczowanie prób logowania po `req.socket.remoteAddress`
  — wcześniej `X-Forwarded-For` pozwalał obchodzić limit 10 nieudanych prób / 5 min.
- **Limit varintów w Native API** — dekodowanie przez potęgowanie zamiast `<<`, odrzucenie
  varintów >5 bajtów (wcześniej ujemna długość ramki mogła przesunąć parser w tył).
- **Twarde limity pamięci**: ramka Native API ≤ 1 MiB, bufor ≤ 2 MiB, OTA ≤ 32 MiB,
  timeout połączenia OTA 120 s (wcześniej nieograniczone `Buffer.concat`).
- **`compose.yaml`: usunięto `SYS_ADMIN`** (zostaje `NET_ADMIN` + `NET_RAW`; SYS_ADMIN
  potrzebny tylko przy `host_compile`).
- **`API_ENCRYPTION_KEY` usunięty z entrypoint/compose** — tryb `virtual_proxy` nie obsługuje
  Noise; pisanie sekcji `api.encryption` do node.yaml uniemożliwiało połączenie z HA.
  Teraz jest tylko ostrzeżenie w logu, gdy taki klucz znajdzie się w YAML.

### Changed
- Workflow `build-docker-image.yml`: obraz `ghcr.io/<owner>/esphome-node-emulator` (było
  `esphome-bt-proxy`), platformy `linux/amd64,linux/arm64` (usunięto arm/v7 — brak oficjalnych
  obrazów node:22 dla tej architektury), cache GHA, trigger na tagi `20*`.
- Dependencje: build-only (`vite`, `@vitejs/plugin-react`, `@tailwindcss/vite`) przeniesione
  do `devDependencies`; runtime to `express`, `lucide-react`, `react`, `react-dom`.
- `README.md` przepisany na polski (instrukcja, porty, tabela ENV, uwagi bezpieczeństwa).
