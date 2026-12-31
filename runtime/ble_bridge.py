#!/usr/bin/env python3
"""
Real Linux BlueZ BLE Scanner / GATT Proxy + mDNS (_esphomelib._tcp) Bridge.
Communicates with server.ts via newline-delimited JSON on stdin/stdout.
Zero fake devices: emits only real BLE advertisements observed on the host HCI adapter.
"""
from __future__ import annotations

import asyncio
import json
import os
import socket
import struct
import sys
import time
import uuid
from pathlib import Path
from typing import Any

try:
    from bleak import BleakClient, BleakScanner
    BLEAK_OK = True
except Exception:
    BLEAK_OK = False

try:
    from zeroconf import ServiceInfo, ServiceStateChange
    from zeroconf.asyncio import AsyncServiceBrowser, AsyncZeroconf
    ZEROCONF_OK = True
except Exception:
    ZEROCONF_OK = False

PEER_SERVICE_TYPE = "_esphome-node._tcp.local."

# Wersja projektu (YYYY.M.P) — spójna z server.ts / package.json / CHANGELOG.md
APP_VERSION = "2026.12.8"

BLE_BASE_SUFFIX = "-0000-1000-8000-00805f9b34fb"

# Bluetooth SIG Characteristic Properties (zgodne z bleak.assigned_numbers.CHARACTERISTIC_PROPERTIES)
PROPERTY_BITS = {
    "broadcast": 0x01,
    "read": 0x02,
    "write-without-response": 0x04,
    "write": 0x08,
    "notify": 0x10,
    "indicate": 0x20,
    "authenticated-signed-writes": 0x40,
    "extended-properties": 0x80,
}


def emit(event: str, payload: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps({"event": event, "payload": payload}, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def _ad(kind: int, data: bytes) -> bytes:
    return bytes([len(data) + 1, kind]) + data


def build_adv_payload(adv: Any, name: str | None) -> bytes:
    """Rekonstruuje surowe dane AD (Advertising Data) z pól BleakAdvertisementData.

    Home Assistant (bleak_esphome) czyta dziś wyłącznie surowe ramki reklam, więc
    składamy je w standardowe struktury AD: flags, nazwa, UUID, manufacturer/service data.
    Całość mieści się w 62 B i nigdy nie ucina struktury AD w połowie.
    """
    limit = 62
    parts: list[bytes] = []
    used = 0

    def add(kind: int, data: bytes) -> bool:
        nonlocal used
        ad = _ad(kind, data)
        if used + len(ad) > limit:
            return False
        parts.append(ad)
        used += len(ad)
        return True

    add(0x01, b"\x06")  # LE General Discoverable, BR/EDR not supported

    if name:
        nb = name.encode("utf-8", "ignore")
        room = limit - used - 2
        if room >= 2:
            add(0x09, nb[: min(20, room)])

    u16: list[int] = []
    u128: list[bytes] = []
    for u in getattr(adv, "service_uuids", None) or []:
        try:
            uu = uuid.UUID(str(u))
        except Exception:
            continue
        s = str(uu).lower()
        if s.endswith(BLE_BASE_SUFFIX) and s.startswith("0000"):
            u16.append(int(s[4:8], 16))
        else:
            u128.append(uu.bytes_le)
    if u16:
        add(0x03, b"".join(struct.pack("<H", x) for x in u16[:8]))
    if u128:
        add(0x07, b"".join(u128[:2]))

    for cid, data in (getattr(adv, "manufacturer_data", None) or {}).items():
        if not data:
            continue
        payload = struct.pack("<H", int(cid)) + bytes(data)
        while payload:
            chunk, payload = payload[:27], payload[27:]
            if not add(0xFF, chunk):
                break

    for u, data in (getattr(adv, "service_data", None) or {}).items():
        try:
            uu = uuid.UUID(str(u))
        except Exception:
            continue
        s = str(uu).lower()
        if s.endswith(BLE_BASE_SUFFIX) and s.startswith("0000"):
            head = struct.pack("<H", int(s[4:8], 16))
        else:
            head = uu.bytes_le
        add(0x16, head + bytes(data or b""))

    tx = getattr(adv, "tx_power", None)
    if tx is not None:
        try:
            add(0x0A, struct.pack("<b", int(tx)))
        except Exception:
            pass

    return b"".join(parts)


def address_type_of(device: Any) -> int:
    """0 = public, 1 = random (z właściwości BlueZ, gdy dostępne)."""
    try:
        props = (device.details or {}).get("props", {})
        at = str(props.get("AddressType", "")).lower()
        if at == "public":
            return 0
        if at == "random":
            return 1
    except Exception:
        pass
    return 1


def props_to_mask(props: Any) -> int:
    mask = 0
    if props is None:
        return 0
    try:
        items = list(props)
    except TypeError:
        items = [props]
    for p in items:
        name = str(getattr(p, "name", p)).lower()
        mask |= PROPERTY_BITS.get(name, 0)
    return mask


def serialize_services(client: Any) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    try:
        services = list(client.services)
    except Exception:
        services = []
    for svc in services:
        schars: list[dict[str, Any]] = []
        for ch in getattr(svc, "characteristics", []) or []:
            descs: list[dict[str, Any]] = []
            for d in getattr(ch, "descriptors", []) or []:
                descs.append({"uuid": str(d.uuid), "handle": int(d.handle)})
            schars.append(
                {
                    "uuid": str(ch.uuid),
                    "handle": int(ch.handle),
                    "properties": props_to_mask(getattr(ch, "properties", None)),
                    "descriptors": descs,
                }
            )
        out.append({"uuid": str(svc.uuid), "handle": int(svc.handle), "characteristics": schars})
    return out


class BlueZBridge:
    def __init__(self) -> None:
        self.hci = os.getenv("RESOLVED_HCI", os.getenv("BT_HCI_DEVICE", "hci0"))
        self.node_name = os.getenv("NODE_NAME", "esphome-bt-proxy")
        self.friendly_name = os.getenv("FRIENDLY_NAME", "ESPHome Bluetooth Proxy")
        self.node_ip = os.getenv("NODE_IP", "127.0.0.1")
        self.api_port = int(os.getenv("API_PORT", "6053"))
        self.web_port = int(os.getenv("WEB_PORT", "8080"))
        self.mac = os.getenv("BT_ADAPTER_MAC", "02:00:00:00:00:01")
        self.enable_mdns = os.getenv("ENABLE_MDNS", "true").lower() == "true"
        self.peer_discovery = os.getenv("ENABLE_PEER_DISCOVERY", "true").lower() == "true"
        self.scan_active = os.getenv("BLE_SCAN_ACTIVE", "true").lower() == "true"
        self.scan_mode_active = True
        self.peers: dict[str, dict[str, Any]] = {}
        self.peer_browser: Any = None
        self.clients: dict[str, Any] = {}
        self.scanner: Any = None
        self.scanner_running = False

    async def start_mdns(self) -> AsyncZeroconf | None:
        if not (self.enable_mdns and ZEROCONF_OK):
            return None
        try:
            azc = AsyncZeroconf()
            info = ServiceInfo(
                "_esphomelib._tcp.local.",
                f"{self.node_name}._esphomelib._tcp.local.",
                addresses=[socket.inet_aton(self.node_ip)],
                port=self.api_port,
                properties={
                    b"version": APP_VERSION.encode(),
                    b"mac": self.mac.replace(":", "").lower().encode(),
                    b"board": b"docker-linux",
                    b"platform": b"ESP32",
                    b"network": b"ethernet",
                    b"friendly_name": self.friendly_name.encode(),
                    b"project_name": b"esphome.bluetooth-proxy",
                    b"project_version": APP_VERSION.encode(),
                },
                server=f"{self.node_name}.local.",
            )
            await azc.async_register_service(info)
            emit("log", {"level": "I", "tag": "mdns", "message": f"Ogłoszono _esphomelib._tcp.local. -> {self.node_ip}:{self.api_port}"})
            # Własny typ usługi do wymiany informacji o panelach między naszymi węzłami
            # (port panelu web zmienia się między hostami, więc jest w TXT; bez żadnych sekretów).
            try:
                panel_info = ServiceInfo(
                    PEER_SERVICE_TYPE,
                    f"{self.node_name}.{PEER_SERVICE_TYPE}",
                    addresses=[socket.inet_aton(self.node_ip)],
                    port=self.web_port,
                    properties={
                        b"name": self.node_name.encode(),
                        b"friendly": self.friendly_name.encode(),
                        b"web": str(self.web_port).encode(),
                        b"api": str(self.api_port).encode(),
                        b"version": APP_VERSION.encode(),
                    },
                    server=f"{self.node_name}.local.",
                )
                await azc.async_register_service(panel_info)
                emit("log", {"level": "I", "tag": "mdns", "message": f"Ogłoszono {PEER_SERVICE_TYPE} -> {self.node_ip}:{self.web_port}"})
            except Exception as exc:
                emit("log", {"level": "W", "tag": "mdns", "message": f"Nie ogłoszono panelu ({PEER_SERVICE_TYPE}): {exc}"})
            return azc
        except Exception as exc:
            emit("log", {"level": "W", "tag": "mdns", "message": f"Pominięto rejestrację mDNS: {exc}"})
            return None

    # ---------------------------------------------------------------------
    # Pasujący nasłuch innych węzłów (mDNS) — bez pingów i cyklicznego HTTP.
    # Browser wysyła zapytanie raz przy starcie, potem tylko odbiera cudze anonse
    # (każdy węzeł sam odświeża swój wpis przed wygaśnięciem TTL).
    # ---------------------------------------------------------------------
    def _emit_peers(self) -> None:
        emit("peers_update", {"peers": sorted(self.peers.values(), key=lambda p: str(p.get("name", "")).lower())})

    async def _peer_state_change(self, azc: AsyncZeroconf, name: str, state_change: Any) -> None:
        try:
            if state_change in (ServiceStateChange.Added, ServiceStateChange.Updated):
                info = await azc.async_get_service_info(PEER_SERVICE_TYPE, name)
                if not info:
                    return
                props: dict[str, str] = {}
                for k, v in (info.properties or {}).items():
                    ks = k.decode("utf-8", "ignore") if isinstance(k, (bytes, bytearray)) else str(k)
                    if isinstance(v, (bytes, bytearray)):
                        props[ks] = v.decode("utf-8", "ignore")
                    elif v is not None:
                        props[ks] = str(v)
                addrs = info.parsed_addresses() or []
                peer = {
                    "name": props.get("name") or name.split(".")[0],
                    "friendly": props.get("friendly", ""),
                    "host": (info.server or "").rstrip("."),
                    "ip": addrs[0] if addrs else "",
                    "webPort": int(props.get("web") or info.port or 0),
                    "apiPort": int(props.get("api") or 0),
                    "version": props.get("version", ""),
                }
                self.peers[name] = peer
                self._emit_peers()
            elif state_change is ServiceStateChange.Removed:
                if self.peers.pop(name, None) is not None:
                    self._emit_peers()
        except Exception as exc:
            emit("log", {"level": "D", "tag": "mdns", "message": f"Peer {name}: {exc}"})

    async def start_peer_browser(self, azc: AsyncZeroconf | None) -> None:
        if not (azc and self.peer_discovery and ZEROCONF_OK):
            return
        try:
            loop = asyncio.get_running_loop()

            def on_change(zeroconf: Any, service_type: str, name: str, state_change: Any) -> None:
                loop.create_task(self._peer_state_change(azc, name, state_change))

            self.peer_browser = AsyncServiceBrowser(
                azc.zeroconf, PEER_SERVICE_TYPE, handlers=[on_change]
            )
            emit("log", {"level": "I", "tag": "mdns", "message": f"Nasłuch innych węzłów: {PEER_SERVICE_TYPE}"})
        except Exception as exc:
            emit("log", {"level": "W", "tag": "mdns", "message": f"Nie uruchomiono nasłuchu węzłów: {exc}"})

    def _make_scanner(self, on_detect: Any) -> Any:
        # Tryb PASYWNY (HA często go żąda) w bleak/BlueZ wymaga or_patterns (monitor bez wzorca
        # nie pojedzie), więc zawsze skanujemy aktywnie — HA dostaje w stanie tryb, o który prosił.
        kwargs: dict[str, Any] = {"detection_callback": on_detect, "scanning_mode": "active"}
        try:
            return BleakScanner(bluez={"adapter": self.hci}, **kwargs)
        except TypeError:
            # starsze bleak bez bluez=
            try:
                return BleakScanner(adapter=self.hci, **kwargs)
            except TypeError:
                return BleakScanner(**kwargs)

    async def start_scanner(self) -> None:
        if not BLEAK_OK:
            emit("log", {"level": "W", "tag": "bluetooth_proxy", "message": "Pakiet bleak niedostępny w środowisku Python"})
            return
        if not Path(f"/sys/class/bluetooth/{self.hci}").exists():
            emit("log", {"level": "W", "tag": "bluetooth_proxy", "message": f"Nie wykryto adaptera /sys/class/bluetooth/{self.hci}"})
            return

        def on_detect(device: Any, adv: Any) -> None:
            if not self.scan_active:
                return
            name = (adv.local_name if adv else None) or device.name
            mfg_id = ""
            if adv and adv.manufacturer_data:
                first_id = next(iter(adv.manufacturer_data.keys()))
                mfg_id = f"0x{first_id:04X}"
            emit("ble_adv", {
                "address": device.address.upper(),
                "name": name or "Unknown BLE",
                "rssi": adv.rssi if adv and adv.rssi is not None else -100,
                "serviceUuids": list((adv.service_uuids if adv else None) or []),
                "manufacturerId": mfg_id,
                "addressType": address_type_of(device),
                "raw": build_adv_payload(adv, name).hex(),
                "ts": time.time(),
            })

        try:
            self.scanner = self._make_scanner(on_detect)
            await self.scanner.start()
            self.scanner_running = True
            emit("ble_ready", {"hci": self.hci, "active": True})
            emit("log", {"level": "I", "tag": "bluetooth_proxy", "message": f"Aktywny skaner BlueZ uruchomiony na {self.hci} (skan aktywny)"})
        except Exception as exc:
            self.scanner_running = False
            emit("ble_ready", {"hci": self.hci, "active": False, "error": str(exc)})
            hint = ""
            if "AccessDenied" in str(exc) or "AppArmor" in str(exc):
                hint = " — host blokuje D-Bus polityką AppArmor; dodaj do compose: security_opt: [\"apparmor=unconfined\"]"
            emit("log", {"level": "E", "tag": "bluetooth_proxy", "message": f"Błąd inicjalizacji skanera BlueZ ({self.hci}): {exc}{hint}"})

    async def _stop_scanner(self) -> None:
        if self.scanner and self.scanner_running:
            try:
                await self.scanner.stop()
            except Exception:
                pass
            self.scanner_running = False

    async def restart_scanner(self) -> None:
        await self._stop_scanner()
        await self.start_scanner()

    def _new_client(self, addr: str) -> Any:
        try:
            return BleakClient(addr, bluez={"adapter": self.hci})
        except TypeError:
            return BleakClient(addr, adapter=self.hci)

    async def handle_commands(self) -> None:
        loop = asyncio.get_running_loop()
        reader = asyncio.StreamReader()
        protocol = asyncio.StreamReaderProtocol(reader)
        await loop.connect_read_pipe(lambda: protocol, sys.stdin)

        while True:
            line = await reader.readline()
            if not line:
                break
            try:
                cmd = json.loads(line.decode("utf-8"))
            except Exception:
                continue
            asyncio.create_task(self.process_command(cmd))

    async def _resp(self, cmd: dict[str, Any], ok: bool, **extra: Any) -> None:
        rid = cmd.get("rid")
        if rid:
            payload = {"rid": rid, "ok": ok}
            payload.update(extra)
            emit("gatt_response", payload)

    async def process_command(self, cmd: dict[str, Any]) -> None:
        action = cmd.get("action")
        try:
            if action == "set_scan":
                self.scan_active = bool(cmd.get("active", True))
                emit("log", {"level": "I", "tag": "bluetooth_proxy", "message": f"Skanowanie BLE -> {'ON' if self.scan_active else 'OFF'}"})
            elif action == "set_scan_mode":
                self.scan_mode_active = bool(cmd.get("active", True))
                emit("log", {"level": "I", "tag": "bluetooth_proxy", "message": f"Tryb skanowania BLE -> {'ACTIVE' if self.scan_mode_active else 'PASSIVE (wykonywany skanem aktywnym)'}"})
            elif action == "gatt_connect":
                await self._gatt_connect(cmd)
            elif action == "gatt_disconnect":
                await self._gatt_disconnect(cmd)
            elif action == "gatt_get_services":
                await self._gatt_get_services(cmd)
            elif action == "gatt_read":
                await self._gatt_read(cmd, descriptor=False)
            elif action == "gatt_read_desc":
                await self._gatt_read(cmd, descriptor=True)
            elif action == "gatt_write":
                await self._gatt_write(cmd, descriptor=False)
            elif action == "gatt_write_desc":
                await self._gatt_write(cmd, descriptor=True)
            elif action == "gatt_notify":
                await self._gatt_notify(cmd)
        except Exception as exc:
            emit("log", {"level": "W", "tag": "bluetooth_proxy", "message": f"Błąd komendy BlueZ ({action}): {exc}"})
            await self._resp(cmd, False, error_code=-1, error=str(exc))

    # --- GATT -----------------------------------------------------------------

    async def _gatt_connect(self, cmd: dict[str, Any]) -> None:
        if not BLEAK_OK:
            await self._resp(cmd, False, error_code=-1, error="bleak unavailable")
            return
        addr = str(cmd.get("address", "")).upper()
        if not addr:
            await self._resp(cmd, False, error_code=-22, error="empty address")
            return
        existing = self.clients.get(addr)
        if existing is not None:
            try:
                if existing.is_connected:
                    await self._resp(cmd, True, connected=True, mtu=int(getattr(existing, "mtu_size", 0) or 23))
                    return
            except Exception:
                pass
            self.clients.pop(addr, None)

        # BlueZ nie pozwala łączyć się w trakcie discovery na tym samym adapterze
        was_running = self.scanner_running
        await self._stop_scanner()
        if was_running:
            emit("ble_ready", {"hci": self.hci, "active": False})
        try:
            client = self._new_client(addr)
            await client.connect()
            self.clients[addr] = client
            mtu = int(getattr(client, "mtu_size", 0) or 23)
            emit("gatt_state", {"address": addr, "connected": True})
            emit("log", {"level": "I", "tag": "bluetooth_proxy", "message": f"GATT: połączono z {addr} (MTU {mtu})"})
            await self._resp(cmd, True, connected=True, mtu=mtu)
        except Exception as exc:
            emit("gatt_state", {"address": addr, "connected": False})
            emit("log", {"level": "W", "tag": "bluetooth_proxy", "message": f"GATT: połączenie z {addr} nieudane: {exc}"})
            await self._resp(cmd, False, connected=False, error_code=self._err_code(exc), error=str(exc))
        finally:
            if was_running:
                await self.start_scanner()

    async def _gatt_disconnect(self, cmd: dict[str, Any]) -> None:
        addr = str(cmd.get("address", "")).upper()
        client = self.clients.pop(addr, None)
        if client is not None:
            try:
                await client.disconnect()
            except Exception:
                pass
        emit("gatt_state", {"address": addr, "connected": False})
        if cmd.get("rid"):
            await self._resp(cmd, True, connected=False)
        else:
            emit("log", {"level": "I", "tag": "bluetooth_proxy", "message": f"GATT: rozłączono {addr}"})

    async def _gatt_get_services(self, cmd: dict[str, Any]) -> None:
        addr = str(cmd.get("address", "")).upper()
        client = self.clients.get(addr)
        if client is None:
            await self._resp(cmd, False, error_code=-107, error="not connected")  # ENOTCONN
            return
        services = serialize_services(client)
        await self._resp(cmd, True, services=services)

    async def _gatt_read(self, cmd: dict[str, Any], descriptor: bool) -> None:
        addr = str(cmd.get("address", "")).upper()
        handle = int(cmd.get("handle", 0))
        client = self.clients.get(addr)
        if client is None:
            await self._resp(cmd, False, handle=handle, error_code=-107, error="not connected")
            return
        try:
            if descriptor:
                data = await client.read_gatt_descriptor(handle)
            else:
                data = await client.read_gatt_char(handle)
            await self._resp(cmd, True, handle=handle, data=bytes(data).hex())
        except Exception as exc:
            await self._resp(cmd, False, handle=handle, error_code=self._err_code(exc), error=str(exc))

    async def _gatt_write(self, cmd: dict[str, Any], descriptor: bool) -> None:
        addr = str(cmd.get("address", "")).upper()
        handle = int(cmd.get("handle", 0))
        data = bytes.fromhex(str(cmd.get("data", "")))
        client = self.clients.get(addr)
        if client is None:
            await self._resp(cmd, False, handle=handle, error_code=-107, error="not connected")
            return
        try:
            if descriptor:
                await client.write_gatt_descriptor(handle, data)
            else:
                response = bool(cmd.get("response", True))
                await client.write_gatt_char(handle, data, response=response)
            await self._resp(cmd, True, handle=handle)
        except Exception as exc:
            await self._resp(cmd, False, handle=handle, error_code=self._err_code(exc), error=str(exc))

    async def _gatt_notify(self, cmd: dict[str, Any]) -> None:
        addr = str(cmd.get("address", "")).upper()
        handle = int(cmd.get("handle", 0))
        enable = bool(cmd.get("enable", True))
        client = self.clients.get(addr)
        if client is None:
            await self._resp(cmd, False, handle=handle, error_code=-107, error="not connected")
            return

        def on_notify(characteristic: Any, data: bytearray) -> None:
            emit(
                "gatt_notify_data",
                {
                    "address": addr,
                    "handle": int(getattr(characteristic, "handle", handle) or handle),
                    "data": bytes(data).hex(),
                },
            )

        try:
            if enable:
                await client.start_notify(handle, on_notify)
            else:
                await client.stop_notify(handle)
            await self._resp(cmd, True, handle=handle)
        except Exception as exc:
            await self._resp(cmd, False, handle=handle, error_code=self._err_code(exc), error=str(exc))

    @staticmethod
    def _err_code(exc: Exception) -> int:
        # najlepszy wysiłek: błędy D-Bus BlueZ w stylu org.bluez.Error.Failed / InProgress
        msg = str(exc)
        mapping = {
            "InProgress": -115,
            "Failed": -5,
            "NotReady": -16,
            "NotAvailable": -19,
            "InvalidArguments": -22,
            "DoesNotExist": -2,
            "AlreadyExists": -17,
            "NotAuthorized": -13,
            "NotPermitted": -1,
        }
        for key, code in mapping.items():
            if key in msg:
                return code
        return -1

    async def run(self) -> None:
        azc = await self.start_mdns()
        await self.start_peer_browser(azc)
        await self.start_scanner()
        try:
            await self.handle_commands()
        finally:
            await self._stop_scanner()
            if azc:
                await azc.async_close()


if __name__ == "__main__":
    asyncio.run(BlueZBridge().run())
