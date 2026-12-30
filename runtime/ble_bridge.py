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
import sys
import time
from pathlib import Path
from typing import Any

try:
    from bleak import BleakClient, BleakScanner
    BLEAK_OK = True
except Exception:
    BLEAK_OK = False

try:
    from zeroconf import ServiceInfo
    from zeroconf.asyncio import AsyncZeroconf
    ZEROCONF_OK = True
except Exception:
    ZEROCONF_OK = False

# Wersja projektu (YYYY.M.P) — spójna z server.ts / package.json / CHANGELOG.md
APP_VERSION = "2026.12.4"


def emit(event: str, payload: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps({"event": event, "payload": payload}, ensure_ascii=False) + "\n")
    sys.stdout.flush()


class BlueZBridge:
    def __init__(self) -> None:
        self.hci = os.getenv("RESOLVED_HCI", os.getenv("BT_HCI_DEVICE", "hci0"))
        self.node_name = os.getenv("NODE_NAME", "esphome-bt-proxy")
        self.friendly_name = os.getenv("FRIENDLY_NAME", "ESPHome Bluetooth Proxy")
        self.node_ip = os.getenv("NODE_IP", "127.0.0.1")
        self.api_port = int(os.getenv("API_PORT", "6053"))
        self.mac = os.getenv("BT_ADAPTER_MAC", "02:00:00:00:00:01")
        self.enable_mdns = os.getenv("ENABLE_MDNS", "true").lower() == "true"
        self.scan_active = os.getenv("BLE_SCAN_ACTIVE", "true").lower() == "true"
        self.clients: dict[str, Any] = {}
        self.scanner: Any = None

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
            return azc
        except Exception as exc:
            emit("log", {"level": "W", "tag": "mdns", "message": f"Pominięto rejestrację mDNS: {exc}"})
            return None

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
            mfg_id = ""
            if adv and adv.manufacturer_data:
                first_id = next(iter(adv.manufacturer_data.keys()))
                mfg_id = f"0x{first_id:04X}"
            emit("ble_adv", {
                "address": device.address.upper(),
                "name": (adv.local_name if adv else None) or device.name or "Unknown BLE",
                "rssi": adv.rssi if adv and adv.rssi is not None else -100,
                "serviceUuids": list((adv.service_uuids if adv else None) or []),
                "manufacturerId": mfg_id,
                "ts": time.time(),
            })

        try:
            # bleak: nowsze wersje chcą bluez={'adapter': ...}; starsze znają tylko adapter=
            try:
                self.scanner = BleakScanner(detection_callback=on_detect, bluez={"adapter": self.hci})
            except TypeError:
                self.scanner = BleakScanner(detection_callback=on_detect, adapter=self.hci)
            await self.scanner.start()
            emit("ble_ready", {"hci": self.hci, "active": True})
            emit("log", {"level": "I", "tag": "bluetooth_proxy", "message": f"Aktywny skaner BlueZ uruchomiony na {self.hci}"})
        except Exception as exc:
            emit("ble_ready", {"hci": self.hci, "active": False, "error": str(exc)})
            hint = ""
            if "AccessDenied" in str(exc) or "AppArmor" in str(exc):
                hint = " — host blokuje D-Bus polityką AppArmor; dodaj do compose: security_opt: [\"apparmor=unconfined\"]"
            emit("log", {"level": "E", "tag": "bluetooth_proxy", "message": f"Błąd inicjalizacji skanera BlueZ ({self.hci}): {exc}{hint}"})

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
                action = cmd.get("action")
                if action == "set_scan":
                    self.scan_active = bool(cmd.get("active", True))
                    emit("log", {"level": "I", "tag": "bluetooth_proxy", "message": f"Skanowanie BLE -> {'ON' if self.scan_active else 'OFF'}"})
                elif action == "gatt_connect" and BLEAK_OK:
                    addr = str(cmd.get("address", "")).upper()
                    if addr and addr not in self.clients:
                        try:
                            client = BleakClient(addr, bluez={"adapter": self.hci})
                        except TypeError:
                            client = BleakClient(addr, adapter=self.hci)
                        await client.connect()
                        self.clients[addr] = client
                        emit("gatt_state", {"address": addr, "connected": True})
                elif action == "gatt_disconnect":
                    addr = str(cmd.get("address", "")).upper()
                    client = self.clients.pop(addr, None)
                    if client:
                        await client.disconnect()
                        emit("gatt_state", {"address": addr, "connected": False})
            except Exception as exc:
                emit("log", {"level": "W", "tag": "bluetooth_proxy", "message": f"Błąd komendy BlueZ: {exc}"})

    async def run(self) -> None:
        azc = await self.start_mdns()
        await self.start_scanner()
        try:
            await self.handle_commands()
        finally:
            if self.scanner:
                try:
                    await self.scanner.stop()
                except Exception:
                    pass
            if azc:
                await azc.async_close()


if __name__ == "__main__":
    asyncio.run(BlueZBridge().run())
