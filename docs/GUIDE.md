# Przewodnik: uruchomienie z gotowego obrazu

Obraz: **`ghcr.io/341-bishop/esphome-node-emulator`** (multi-arch: `linux/amd64`, `linux/arm64`, `linux/arm/v7` — m.in. Raspberry Pi 3 / HyperBian 32-bit)
Tagi: `latest`, `2026.12.1` (numer wersji), `sha-<commit>`.

Kontener udaje sprzętowy węzeł ESPHome z **Bluetooth Proxy**. Wymaga hosta z Linuxem i
fizycznym adapterem Bluetooth (wbudowany albo dongiel USB). Adapter pozostaje własnością hosta —
kontener tylko rozmawia z nim przez systemowy D-Bus (BlueZ) i sysfs.

## 1. Wymagania na hoście

- Linux z BlueZ (`bluetoothd` działa, `systemctl status bluetooth`).
- Adapter BLE widoczny w `/sys/class/bluetooth/hci*` (sprawdź: `hciconfig -a` albo `bluetoothctl list`).
- Dostęp do `/var/run/dbus/system_bus_socket` i `/sys/class/bluetooth` (montujemy w compose).
- Wolne porty: `6053/tcp` (Native API dla HA), `3232/tcp` (OTA), `8080/tcp` (panel webowy).
- Sieć w trybie **host** — inaczej mDNS (`_esphomelib._tcp`) nie wyjdzie poza kontener i
  Home Assistant nie wykryje węzła automatycznie.

## 2. Szybki start — docker compose (zalecane)

Zapisz jako `compose.yaml` (albo `docker-compose.yml`) w dowolnym katalogu i uruchom `docker compose up -d`.

```yaml
services:
  esphome-node-emulator:
    image: ghcr.io/341-bishop/esphome-node-emulator:2026.12.1
    container_name: esphome-bt-proxy
    restart: unless-stopped
    # Sieć host: mDNS (_esphomelib._tcp) + bezpośrednie porty 6053 / 3232 / 8080
    network_mode: host
    # Minimalne uprawnienia dla stosu HCI (BlueZ)
    cap_add:
      - NET_ADMIN
      - NET_RAW
    # Gdy host blokuje D-Bus profilem AppArmor (log: "AppArmor ... AccessDenied"):
    # security_opt:
    #   - apparmor=unconfined
    environment:
      - TZ=Europe/Warsaw
      # Tożsamość węzła widoczna w Home Assistant
      - NODE_NAME=bt-proxy-salon
      - FRIENDLY_NAME=Bluetooth Proxy Salon
      # Puste = wykrywanie automatyczne; wpisz IP hosta, jeśli mDNS nie działa w Twojej sieci
      - NODE_IP=
      # Obszar proponowany w Home Assistant (puste = bez propozycji)
      - SUGGESTED_AREA=
      # Wybór adaptera: po nazwie HCI albo po adresie MAC dongla (gdy jest ich kilka)
      - BT_HCI_DEVICE=hci0
      - BT_ADAPTER_MAC=
      # Porty
      - API_PORT=6053
      - OTA_PORT=3232
      - WEB_PORT=8080
      # Logowanie do panelu webowego (opcjonalne, oba pola razem)
      - WEB_AUTH_USER=admin
      - WEB_AUTH_PASSWORD=zmien_to_haslo
      # Hasło Web OTA /update (opcjonalne; przy pustym WEB_AUTH i OTA_PASSWORD /update jest zablokowane)
      - OTA_PASSWORD=
      # Świadoma zgoda na Web OTA bez żadnej ochrony (domyślnie false = 403)
      - OTA_ALLOW_UNAUTHENTICATED=false
      # Bluetooth Proxy
      - BLE_ACTIVE_CONNECTIONS=5
      - BLE_SCAN_ACTIVE=true
      - LOG_LEVEL=INFO
      - ENABLE_MDNS=true
      # Lista innych węzłów emulatora w panelu (mDNS, bez pingów; false = wyłączone)
      - ENABLE_PEER_DISCOVERY=true
    volumes:
      - /var/run/dbus:/var/run/dbus:ro
      - /sys/class/bluetooth:/sys/class/bluetooth:ro
      # konfiguracja i dane OTA zachowane między restartami
      - ./config:/config
      - ./data:/data
```

Po starcie: panel pod `http://<IP-hosta>:8080`, logi `docker compose logs -f`.

## 3. Alternatywa — jedno `docker run`

```bash
docker run -d --name esphome-bt-proxy \
  --restart unless-stopped \
  --network host \
  --cap-add NET_ADMIN --cap-add NET_RAW \
  -e NODE_NAME=bt-proxy-salon \
  -e FRIENDLY_NAME="Bluetooth Proxy Salon" \
  -e BT_HCI_DEVICE=hci0 \
  -e WEB_AUTH_USER=admin -e WEB_AUTH_PASSWORD=zmien_to_haslo \
  -v /var/run/dbus:/var/run/dbus:ro \
  -v /sys/class/bluetooth:/sys/class/bluetooth:ro \
  -v "$PWD/config:/config" -v "$PWD/data:/data" \
  ghcr.io/341-bishop/esphome-node-emulator:2026.12.1
```

## 4. Podłączenie do Home Assistant

1. Upewnij się, że HA jest w tej samej sieci LAN (mDNS).
2. HA → **Ustawienia → Urządzenia i usługi → Dodaj integrację → ESPHome**.
3. Węzeł powinien pojawić się na liście wykrytych (`bt-proxy-salon`). Jeśli nie — podaj
   ręcznie `IP-hosta` i port `6053`.
4. **Nie podawaj klucza szyfrowania** — tryb `virtual_proxy` nie obsługuje szyfrowania Noise;
   pole zostaw puste (jeśli w `node.yaml` pojawi się `api.encryption`, w logu będzie ostrzeżenie,
   a HA się nie połączy).
5. Po dodaniu w encjach HA pojawią się m.in. sensory węzła (`node_uptime`, `host_free_ram`) a
   reklamy BLE z hosta zaczną trafiać do integracji Bluetooth w HA.

## 5. Panel webowy

- `http://<IP-hosta>:8080` — status węzła, lista urządzeń BLE (na żywo), logi (SSE), OTA.
- Gdy ustawione `WEB_AUTH_USER` + `WEB_AUTH_PASSWORD` — logowanie Bearer (sesja 24 h,
  limit 10 nieudanych prób / 5 min na adres).
- Web OTA (`POST /update`) wymaga sesji panelu albo `OTA_PASSWORD`; bez żadnego z nich → 403.

## 6. Konfiguracja: priorytet

**ENV (niepuste) > `/config/node.yaml` > wartości domyślne.** Jeśli `/config/node.yaml` nie
istnieje, entrypoint generuje go z ENV przy pierwszym starcie. Pełna lista zmiennych:
[.env.example](../.env.example).

| Zmienna | Domyślnie | Znaczenie |
|---------|-----------|-----------|
| `NODE_NAME` / `FRIENDLY_NAME` | `esphome-bt-proxy` / `ESPHome Bluetooth Proxy` | nazwa węzła w HA / mDNS |
| `NODE_IP` | auto (pierwsze nie-loopback IPv4) | adres ogłaszany w mDNS |
| `SUGGESTED_AREA` | puste | obszar proponowany przez HA przy dodawaniu węzła (puste = brak propozycji) |
| `BT_ADAPTER_MAC` / `BT_HCI_DEVICE` | — / `hci0` | wybór adaptera: **MAC jest nadrzędny** (hciN wyliczany z MAC); `BT_HCI_DEVICE` tylko fallback |
| `API_PORT` / `OTA_PORT` / `WEB_PORT` | `6053` / `3232` / `8080` | porty |
| `WEB_AUTH_USER` / `WEB_AUTH_PASSWORD` | puste | logowanie panelu (oba pola razem) |
| `OTA_PASSWORD` | puste | hasło Web OTA |
| `OTA_ALLOW_UNAUTHENTICATED` | `false` | świadome otwarcie Web OTA bez ochrony |
| `BLE_ACTIVE_CONNECTIONS` | `5` | limit równoległych połączeń GATT |
| `BLE_SCAN_ACTIVE` | `true` | skanowanie BLE on/off |
| `ENABLE_MDNS` | `true` | rejestracja `_esphomelib._tcp` (i `_esphome-node._tcp` dla listy węzłów) |
| `ENABLE_PEER_DISCOVERY` | `true` | nasłuch innych węzłów emulatora (mDNS) → lista „Inne węzły” w panelu |
| `ESPHOME_MODE` | `virtual_proxy` | `host_compile` tylko w obrazie z `WITH_ESPHOME=1` |

## 7. Rozwiązywanie problemów

| Objaw | Co sprawdzić |
|-------|--------------|
| Kontener restartuje się w pętli, log: `EADDRINUSE ... 8080` | port panelu zajęty na hoście (przy `network_mode: host` port kontenera = port hosta). Ustaw `WEB_PORT=8088` (albo inny wolny) w `environment` |
| Log: `Brak fizycznego adaptera Bluetooth (hci0)` | czy `/sys/class/bluetooth/hci0` istnieje na hoście; **czy w `volumes` są oba montaże** `/var/run/dbus:/var/run/dbus:ro` i `/sys/class/bluetooth:/sys/class/bluetooth:ro`; czy adapter nie jest zablokowany (`rfkill list`) |
| Kilka adapterów, zły wybrany | ustaw `BT_ADAPTER_MAC=AA:BB:CC:DD:EE:FF` (MAC dongla; skopiuj z panelu) — `hciN` jest wyliczany z MAC, `BT_HCI_DEVICE` to tylko fallback |
| Panel pokazuje `MAC: —` przy adapterze | jądro nie eksponuje `/sys/class/bluetooth/hciN/address` i `hciconfig` nie odpowiedział (sprawdź, czy w kontenerze działa `hciconfig -a`; obraz zawiera bluez) |
| Log `Błąd inicjalizacji skanera BlueZ ... AppArmor ... AccessDenied` | profil AppArmor hosta (`docker-default`) blokuje wysyłanie do systemowego D-Busa — dodaj do usługi w compose: `security_opt: ["apparmor=unconfined"]` (kontener i tak ma już `NET_ADMIN`/`NET_RAW`; ew. własny profil AppArmor dopuszczający D-Bus) |
| Log `Błąd inicjalizacji skanera BlueZ ... Permission denied` | montaż `/var/run/dbus:/var/run/dbus:ro` bywa niewystarczający na niektórych hostach — zmień na `:rw` (lub `:ro` na samym sockecie) |
| HA nie widzi węzła po mDNS | `network_mode: host` obowiązkowo; sprawdź `avahi-browse -rt _esphomelib._tcp`; w ostateczności dodaj integrację ręcznie po IP:6053 |
| HA łączy się, po czym rozłącza | w `node.yaml` jest `api: encryption:` — usuń klucz (tryb `virtual_proxy` nie szyfruje) |
| Panel pyta o hasło, a nie chcesz | wyczyść `WEB_AUTH_USER` i `WEB_AUTH_PASSWORD` (oba muszą być puste) |
| Web OTA zwraca 403 | ustaw `WEB_AUTH_*` albo `OTA_PASSWORD` (albo świadomie `OTA_ALLOW_UNAUTHENTICATED=true`) |
| Brak urządzeń BLE w panelu | `BLE_SCAN_ACTIVE=true`, sprawdź log `bluetooth_proxy`; urządzenia spoza zasięgu po prostu się nie pojawią |

## 8. Aktualizacja

```bash
docker compose pull && docker compose up -d
```

Panel → „Aktualizacja OTA" pozwala też wgrać plik (m.in. nowy `node.yaml`), ale nie podmienia
samego obrazu — do nowej wersji obrazu służy `pull`/`up -d`.

## 9. Build własnego obrazu (opcjonalnie)

```bash
git clone https://github.com/341-Bishop/esphome-node-emulator.git
cd esphome-node-emulator
docker build -t esphome-node-emulator:2026.12.1 .
# z obsługą ESPHOME_MODE=host_compile (cięższe, ciągnie esphome/PlatformIO):
docker build --build-arg WITH_ESPHOME=1 -t esphome-node-emulator:2026.12.1-host .
```

Bezpieczeństwo i szczegóły techniczne: [README](../README.md), historia zmian: [CHANGELOG](../CHANGELOG.md).
