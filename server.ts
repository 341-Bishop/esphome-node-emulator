import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import express from 'express';

// Wersja projektu (YYYY.M.P) — spójna z package.json / CHANGELOG.md
const APP_VERSION = '2026.12.8';
// Twarde limity ramek — chronią przed pamięciowym DoS od klienta LAN
const MAX_NATIVE_API_FRAME = 1024 * 1024;
const MAX_NATIVE_API_BUFFER = 2 * 1024 * 1024;
const MAX_OTA_PAYLOAD = 32 * 1024 * 1024;

// ---------------------------------------------------------------------------
// ESPHome Native API (TCP 6053) minimal VarUint + Protobuf encoder
// ---------------------------------------------------------------------------
function encodeVaruint(value: number): Buffer {
  let v = BigInt(value);
  const out: number[] = [];
  while (v > 0x7fn) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v & 0x7fn));
  return Buffer.from(out);
}

function pbVarint(field: number, value: number | bigint): Buffer {
  const v = BigInt(value);
  if (v === 0n) return Buffer.alloc(0);
  const tag = encodeVaruint((field << 3) | 0);
  const out: number[] = [];
  let cur = v & 0xffffffffffffffffn;
  while (cur > 0x7fn) {
    out.push(Number((cur & 0x7fn) | 0x80n));
    cur >>= 7n;
  }
  out.push(Number(cur & 0x7fn));
  return Buffer.concat([tag, Buffer.from(out)]);
}

function pbString(field: number, value: string): Buffer {
  if (!value) return Buffer.alloc(0);
  const raw = Buffer.from(value, 'utf8');
  return Buffer.concat([encodeVaruint((field << 3) | 2), encodeVaruint(raw.length), raw]);
}

function pbBytes(field: number, raw: Buffer): Buffer {
  if (raw.length === 0) return Buffer.alloc(0);
  return Buffer.concat([encodeVaruint((field << 3) | 2), encodeVaruint(raw.length), raw]);
}

function pbFloat(field: number, value: number): Buffer {
  const buf = Buffer.alloc(4);
  buf.writeFloatLE(value, 0);
  return Buffer.concat([encodeVaruint((field << 3) | 5), buf]);
}

function pbSint32(field: number, value: number): Buffer {
  const zz = ((value << 1) ^ (value >> 31)) >>> 0;
  return pbVarint(field, zz);
}

function esphomeFrame(msgType: number, payload: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from([0x00]),
    encodeVaruint(payload.length),
    encodeVaruint(msgType),
    payload,
  ]);
}

// ---------------------------------------------------------------------------
// Minimalny dekoder protobuf (do odczytu ramek przychodzących z Home Assistanta)
// ---------------------------------------------------------------------------
interface PbField {
  field: number;
  wire: number;
  varint?: bigint;
  bytes?: Buffer;
}

function pbDecode(buf: Buffer): PbField[] {
  const out: PbField[] = [];
  let i = 0;
  const readVar = (): bigint | null => {
    let res = 0n;
    let shift = 0n;
    while (i < buf.length) {
      const b = buf[i++];
      res |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return res;
      shift += 7n;
      if (shift > 63n) return null;
    }
    return null;
  };
  while (i < buf.length) {
    const tag = readVar();
    if (tag === null) break;
    const field = Number(tag >> 3n);
    const wire = Number(tag & 7n);
    if (wire === 0) {
      const v = readVar();
      if (v === null) break;
      out.push({ field, wire, varint: v });
    } else if (wire === 2) {
      const len = readVar();
      if (len === null || i + Number(len) > buf.length) break;
      const b = buf.subarray(i, i + Number(len));
      i += Number(len);
      out.push({ field, wire, bytes: b });
    } else if (wire === 1) {
      i += 8;
    } else if (wire === 5) {
      i += 4;
    } else {
      break;
    }
  }
  return out;
}

function pbFieldVarint(fields: PbField[], field: number): bigint | undefined {
  return fields.find((f) => f.field === field && f.varint !== undefined)?.varint;
}

function pbFieldBytes(fields: PbField[], field: number): Buffer | undefined {
  return fields.find((f) => f.field === field && f.bytes !== undefined)?.bytes;
}

function pbPackedUint64(field: number, values: bigint[]): Buffer {
  if (values.length === 0) return Buffer.alloc(0);
  const inner = Buffer.concat(values.map((v) => encodeVaruintBig(v)));
  return Buffer.concat([encodeVaruint((field << 3) | 2), encodeVaruint(inner.length), inner]);
}

function encodeVaruintBig(value: bigint): Buffer {
  let v = value;
  const out: number[] = [];
  while (v > 0x7fn) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v & 0x7fn));
  return Buffer.from(out);
}

function bigIntToMac(value: bigint): string {
  const hex = value.toString(16).toUpperCase().padStart(12, '0').slice(-12);
  return hex.match(/.{2}/g)!.join(':');
}

// Standardowa baza UUID Bluetooth SIG: 16/32-bit UUID → short_uuid, inaczej para uint64 (high, low)
const BLE_BASE_SUFFIX_HEX = '00001000800000805f9b34fb';

function uuidToShortOrSplit(uuid: string): { short?: number; high?: bigint; low?: bigint } {
  const hex = uuid.toLowerCase().replace(/[^0-9a-f]/g, '');
  if (hex.length === 32 && hex.endsWith(BLE_BASE_SUFFIX_HEX)) {
    const short = parseInt(hex.slice(0, 8), 16);
    if (Number.isFinite(short) && short !== 0) return { short };
  }
  const padded = hex.padStart(32, '0').slice(-32);
  return { high: BigInt(`0x${padded.slice(0, 16)}`), low: BigInt(`0x${padded.slice(16)}`) };
}

function macToBigInt(mac: string): bigint {
  const clean = mac.replace(/[^0-9a-fA-F]/g, '');
  return clean ? BigInt(`0x${clean}`) : 0n;
}

// ---------------------------------------------------------------------------
// Security Helpers (Optional ENV-based Web Auth)
// ---------------------------------------------------------------------------
function safeCompareStrings(a: string, b: string): boolean {
  const hashA = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hashB = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

interface SessionRecord {
  username: string;
  expiresAt: number;
}

class OptionalWebAuth {
  private readonly user = (process.env.WEB_AUTH_USER || '').trim();
  private readonly password = (process.env.WEB_AUTH_PASSWORD || '').trim();
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly failedAttempts = new Map<string, { count: number; resetAt: number }>();
  private readonly sessionTtlMs = 24 * 60 * 60 * 1000;

  get enabled(): boolean {
    return this.user.length > 0 && this.password.length > 0;
  }

  private pruneExpired() {
    const now = Date.now();
    for (const [token, rec] of this.sessions.entries()) {
      if (rec.expiresAt <= now) this.sessions.delete(token);
    }
    for (const [ip, rec] of this.failedAttempts.entries()) {
      if (rec.resetAt <= now) this.failedAttempts.delete(ip);
    }
  }

  verifyBearerHeader(headerVal: string | undefined): SessionRecord | null {
    if (!this.enabled) return { username: 'local', expiresAt: Number.MAX_SAFE_INTEGER };
    if (!headerVal || !headerVal.startsWith('Bearer ')) return null;
    const token = headerVal.slice(7).trim();
    if (!token) return null;
    this.pruneExpired();
    const rec = this.sessions.get(token);
    if (!rec || rec.expiresAt <= Date.now()) {
      this.sessions.delete(token);
      return null;
    }
    return rec;
  }

  login(ip: string, username: string, password: string): { ok: true; token: string; username: string } | { ok: false; status: number; error: string } {
    if (!this.enabled) {
      return { ok: true, token: '', username: 'local' };
    }
    this.pruneExpired();

    const now = Date.now();
    const attempt = this.failedAttempts.get(ip);
    if (attempt && attempt.count >= 10 && attempt.resetAt > now) {
      return {
        ok: false,
        status: 429,
        error: 'Zbyt wiele nieudanych prób logowania. Spróbuj ponownie za kilka minut.',
      };
    }

    const userMatch = safeCompareStrings(username.trim(), this.user);
    const passMatch = safeCompareStrings(password, this.password);

    if (!userMatch || !passMatch) {
      const nextCount = attempt && attempt.resetAt > now ? attempt.count + 1 : 1;
      this.failedAttempts.set(ip, { count: nextCount, resetAt: now + 5 * 60 * 1000 });
      return { ok: false, status: 401, error: 'Nieprawidłowy login lub hasło.' };
    }

    this.failedAttempts.delete(ip);
    const token = crypto.randomBytes(32).toString('hex');
    this.sessions.set(token, {
      username: this.user,
      expiresAt: now + this.sessionTtlMs,
    });
    return { ok: true, token, username: this.user };
  }

  logout(headerVal: string | undefined) {
    if (!headerVal || !headerVal.startsWith('Bearer ')) return;
    const token = headerVal.slice(7).trim();
    if (token) this.sessions.delete(token);
  }
}

// ---------------------------------------------------------------------------
// Host & Hardware Inspection Helpers (Real Linux Data Only)
// ---------------------------------------------------------------------------
function detectHostIpv4(): string {
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    if (!list) continue;
    for (const iface of list) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return '127.0.0.1';
}

export interface BluetoothAdapterInfo {
  hci: string;
  mac: string;
  bus: string;
  driver: string;
  product: string;
  type: string;
}

/**
 * Adres MAC adaptera. Od nowszych jąder sysfs /sys/class/bluetooth/hciN/address
 * nie istnieje — wtedy pytamy BlueZ (hciconfig, awaryjnie bluetoothctl).
 * Zwraca pusty string, gdy MAC nie da się ustalić (NIGDY nie wymyślamy adresu).
 */
function readAdapterMac(hci: string, sysfsBase: string): string {
  try {
    const fromSysfs = fs.readFileSync(path.join(sysfsBase, 'address'), 'utf8').trim().toUpperCase();
    if (/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(fromSysfs)) return fromSysfs;
  } catch {
    // brak pliku w nowszych jądrach — schodzimy do hciconfig
  }
  try {
    const res = spawnSync('hciconfig', [hci, 'a'], { encoding: 'utf8', timeout: 4000 });
    const m = (res.stdout || '').match(/BD Address:\s*([0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5})/);
    if (m) return m[1].toUpperCase();
  } catch {
    // brak hciconfig / brak dostępu do gniazda HCI
  }
  try {
    const res = spawnSync('bluetoothctl', ['list'], { encoding: 'utf8', timeout: 4000 });
    const macs = Array.from((res.stdout || '').matchAll(/Controller\s+([0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5})/g)).map((m) => m[1].toUpperCase());
    if (macs.length === 1) return macs[0];
  } catch {
    // brak bluetoothctl
  }
  return '';
}

function detectBluetoothAdapters(): BluetoothAdapterInfo[] {
  const btDir = '/sys/class/bluetooth';
  if (!fs.existsSync(btDir)) return [];
  try {
    const entries = fs
      .readdirSync(btDir)
      .filter((name) => /^hci\d+$/.test(name))
      .sort();
    return entries.map((hci) => {
      const base = path.join(btDir, hci);
      let mac = '';
      let type = 'BR/EDR';
      let bus = 'Nieznana';
      let driver = '';
      let product = '';

      mac = readAdapterMac(hci, base);
      try {
        const rawType = fs.readFileSync(path.join(base, 'type'), 'utf8').trim();
        if (rawType) type = rawType;
      } catch {
        // default
      }
      try {
        const uevent = fs.readFileSync(path.join(base, 'device', 'uevent'), 'utf8');
        const drvMatch = uevent.match(/^DRIVER=(.+)$/m);
        const prodMatch = uevent.match(/^PRODUCT=(.+)$/m);
        const devTypeMatch = uevent.match(/^DEVTYPE=(.+)$/m);
        const modMatch = uevent.match(/^MODALIAS=([a-zA-Z0-9_-]+):/m);
        if (drvMatch?.[1]) driver = drvMatch[1].trim();
        if (prodMatch?.[1]) product = prodMatch[1].trim();
        if (modMatch?.[1]) bus = modMatch[1].toUpperCase();
        else if (devTypeMatch?.[1]) bus = devTypeMatch[1].toUpperCase();
      } catch {
        // ignore if uevent unreadable
      }

      return { hci, mac, bus, driver, product, type };
    });
  } catch {
    return [];
  }
}

function readHostCpuTempC(): number | null {
  try {
    const thermalDir = '/sys/class/thermal';
    if (!fs.existsSync(thermalDir)) return null;
    const zones = fs.readdirSync(thermalDir).filter((z) => z.startsWith('thermal_zone'));
    for (const zone of zones) {
      const raw = fs.readFileSync(path.join(thermalDir, zone, 'temp'), 'utf8').trim();
      const val = Number(raw);
      if (Number.isFinite(val) && val > 0) {
        return Number((val > 1000 ? val / 1000 : val).toFixed(1));
      }
    }
  } catch {
    // ignore unavailable thermal sysfs
  }
  return null;
}

// ---------------------------------------------------------------------------
// Minimal ESPHome YAML section parser (supports ENV > node.yaml > defaults)
// ---------------------------------------------------------------------------
interface ParsedYamlSettings {
  nodeName?: string;
  friendlyName?: string;
  apiPort?: number;
  otaPort?: number;
  otaPassword?: string;
  webPort?: number;
  logLevel?: string;
  bleScanActive?: boolean;
}

function parseNodeYaml(raw: string): ParsedYamlSettings {
  const out: ParsedYamlSettings = {};
  const lines = raw.split(/\r?\n/);
  let section = '';

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    // Top-level YAML section (no leading indentation)
    const topMatch = line.match(/^([a-zA-Z0-9_]+):\s*(.*)$/);
    if (topMatch) {
      section = topMatch[1];
      continue;
    }

    const kvMatch = trimmed.replace(/^-\s+/, '').match(/^([a-zA-Z0-9_]+):\s*(.+)$/);
    if (!kvMatch) continue;
    const key = kvMatch[1];
    const val = kvMatch[2].replace(/\s+#.*$/, '').trim().replace(/^["']|["']$/g, '');

    if (section === 'esphome') {
      if (key === 'name' && val) out.nodeName = val;
      if (key === 'friendly_name' && val) out.friendlyName = val;
    } else if (section === 'api') {
      if (key === 'port' && Number.isFinite(Number(val))) out.apiPort = Number(val);
    } else if (section === 'ota') {
      if (key === 'port' && Number.isFinite(Number(val))) out.otaPort = Number(val);
      if (key === 'password' && val) out.otaPassword = val;
    } else if (section === 'web_server') {
      if (key === 'port' && Number.isFinite(Number(val))) out.webPort = Number(val);
    } else if (section === 'logger') {
      if (key === 'level' && val) out.logLevel = val.toUpperCase();
    } else if (section === 'esp32_ble_tracker') {
      if (key === 'active') out.bleScanActive = val.toLowerCase() === 'true';
    }
  }

  return out;
}

type ConfigSource = 'env' | 'yaml' | 'default';

function envNonEmpty(name: string): string | undefined {
  const val = process.env[name];
  return val && val.trim().length > 0 ? val.trim() : undefined;
}

// ---------------------------------------------------------------------------
// ESPHome Virtual Node Runtime
// ---------------------------------------------------------------------------
type LogLevel = 'D' | 'I' | 'W' | 'E';

interface LogEntry {
  id: string;
  ts: string;
  level: LogLevel;
  tag: string;
  message: string;
}

interface RealBleDevice {
  address: string;
  name: string;
  rssi: number;
  manufacturerId: string;
  serviceUuids: string[];
  packets: number;
  lastSeenMs: number;
  connected: boolean;
}

interface OtaRecord {
  id: string;
  ts: string;
  filename: string;
  method: 'Web OTA (/update)' | 'Native OTA (3232)';
  sizeBytes: number;
  sha256: string;
  yamlReloaded: boolean;
}

class EspHomeNodeRuntime {
  readonly esphomeVersion = APP_VERSION;
  // BluetoothProxyFeature: PASSIVE_SCAN(1) | ACTIVE_CONNECTIONS(2) | REMOTE_CACHING(4)
  // | CACHE_CLEARING(16) | RAW_ADVERTISEMENTS(32) | STATE_AND_MODE(64) = 119.
  // REMOTE_CACHING jest wymagane przez aioesphomeapi 46+/bleak_esphome 4.x: bez niego
  // HA odmawia łączenia się przez proxy („does not support REMOTE_CACHING feature").
  // (bez PAIRING — nie realizujemy parowania; cache usług trzyma HA po swojej stronie)
  readonly btProxyFeatures = 1 | 2 | 4 | 16 | 32 | 64;

  nodeName = 'esphome-bt-proxy';
  friendlyName = 'ESPHome Bluetooth Proxy';
  nodeIp = detectHostIpv4();
  timezone = process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  hciDevice = 'hci0';
  adapterMac = '';
  configuredAdapterMac = '';
  apiPort = 6053;
  otaPort = 3232;
  otaPassword = '';
  webPort = 3000;
  maxBleConnections = Number(process.env.BLE_ACTIVE_CONNECTIONS || 5);
  bleScanActive = true;
  logLevel = 'INFO';
  esphomeMode = process.env.ESPHOME_MODE || 'virtual_proxy';
  enableMdns = (process.env.ENABLE_MDNS || 'true').toLowerCase() === 'true';

  configSources: Record<string, ConfigSource> = {};
  yamlFilePresent = false;

  configDir = process.env.CONFIG_DIR || path.resolve(process.cwd(), 'config');
  dataDir = process.env.DATA_DIR || path.resolve(process.cwd(), 'data');
  configPath = path.join(this.configDir, 'node.yaml');
  otaDir = path.join(this.dataDir, 'ota');

  startedAtMs = Date.now();
  apiListening = false;
  otaListening = false;
  bleHardwareDetected = false;
  bleBridgeActive = false;
  bleAdapters: BluetoothAdapterInfo[] = [];
  blePacketsTotal = 0;

  logs: LogEntry[] = [];
  bleDevices = new Map<string, RealBleDevice>();
  otaHistory: OtaRecord[] = [];
  sseClients = new Set<express.Response>();
  apiClients = new Set<net.Socket>();
  bleApiSubscribers = new Set<net.Socket>();
  connFreeSubscribers = new Set<net.Socket>();
  stateSubscribers = new Set<net.Socket>();
  bleScannerActiveMode = true;
  suggestedArea = '';
  peerDiscovery = (process.env.ENABLE_PEER_DISCOVERY || 'true').toLowerCase() !== 'false';
  peers: Array<{
    name: string;
    friendly?: string;
    host?: string;
    ip: string;
    webPort: number;
    apiPort?: number;
    version?: string;
  }> = [];
  pendingGattRequests = new Map<
    string,
    { socket: net.Socket; action: string; address: string; handle?: number }
  >();
  gattRid = 0;
  bleBridgeProc: ChildProcessWithoutNullStreams | null = null;

  constructor(readonly webAuth: OptionalWebAuth) {
    fs.mkdirSync(this.configDir, { recursive: true });
    fs.mkdirSync(this.otaDir, { recursive: true });
    this.resolveConfiguration();
    this.inspectHardware();
  }

  /**
   * Resolves settings with strict precedence:
   *   ENV (if explicitly set & non-empty) > /config/node.yaml > built-in defaults
   */
  resolveConfiguration(preferYamlOverEnvForIdentity = false) {
    let yamlCfg: ParsedYamlSettings = {};
    this.yamlFilePresent = fs.existsSync(this.configPath);

    if (this.yamlFilePresent) {
      try {
        const raw = fs.readFileSync(this.configPath, 'utf8');
        yamlCfg = parseNodeYaml(raw);
        if (/^\s*encryption\s*:/m.test(raw)) {
          this.emitLog(
            'W',
            'api',
            'Wykryto sekcję api.encryption w node.yaml — tryb virtual_proxy nie obsługuje szyfrowania Noise; usuń klucz, inaczej Home Assistant nie połączy się z węzłem.'
          );
        }
      } catch (err) {
        this.emitLog('E', 'config', `Błąd parsowania ${this.configPath}: ${String(err)}`);
      }
    }

    const pickString = (
      key: string,
      envKey: string,
      yamlVal: string | undefined,
      fallback: string,
      allowYamlOverride = false
    ): string => {
      const e = envNonEmpty(envKey);
      if (allowYamlOverride && yamlVal) {
        this.configSources[key] = 'yaml';
        return yamlVal;
      }
      if (e !== undefined) {
        this.configSources[key] = 'env';
        return e;
      }
      if (yamlVal !== undefined) {
        this.configSources[key] = 'yaml';
        return yamlVal;
      }
      this.configSources[key] = 'default';
      return fallback;
    };

    const pickNumber = (
      key: string,
      envKey: string,
      yamlVal: number | undefined,
      fallback: number
    ): number => {
      const e = envNonEmpty(envKey);
      if (e !== undefined && Number.isFinite(Number(e))) {
        this.configSources[key] = 'env';
        return Number(e);
      }
      if (yamlVal !== undefined && Number.isFinite(yamlVal)) {
        this.configSources[key] = 'yaml';
        return yamlVal;
      }
      this.configSources[key] = 'default';
      return fallback;
    };

    this.nodeName = pickString('nodeName', 'NODE_NAME', yamlCfg.nodeName, 'esphome-bt-proxy', preferYamlOverEnvForIdentity);
    this.friendlyName = pickString('friendlyName', 'FRIENDLY_NAME', yamlCfg.friendlyName, 'ESPHome Bluetooth Proxy', preferYamlOverEnvForIdentity);
    this.nodeIp = pickString('nodeIp', 'NODE_IP', undefined, detectHostIpv4());
    this.hciDevice = pickString('hciDevice', 'RESOLVED_HCI', envNonEmpty('BT_HCI_DEVICE'), 'hci0');
    this.configuredAdapterMac = (envNonEmpty('BT_ADAPTER_MAC') || '').toUpperCase();
    this.configSources.adapterMac = this.configuredAdapterMac ? 'env' : 'default';
    this.apiPort = pickNumber('apiPort', 'API_PORT', yamlCfg.apiPort, 6053);
    this.otaPort = pickNumber('otaPort', 'OTA_PORT', yamlCfg.otaPort, 3232);
    this.otaPassword = pickString('otaPassword', 'OTA_PASSWORD', yamlCfg.otaPassword, '');
    this.logLevel = pickString('logLevel', 'LOG_LEVEL', yamlCfg.logLevel, 'INFO').toUpperCase();
    this.suggestedArea = pickString('suggestedArea', 'SUGGESTED_AREA', undefined, '');

    const envWebPort = envNonEmpty('PORT') || envNonEmpty('WEB_PORT');
    if (envWebPort && Number.isFinite(Number(envWebPort))) {
      this.webPort = Number(envWebPort);
      this.configSources.webPort = 'env';
    } else if (process.env.NODE_ENV === 'production' && yamlCfg.webPort) {
      this.webPort = yamlCfg.webPort;
      this.configSources.webPort = 'yaml';
    } else {
      this.webPort = process.env.NODE_ENV === 'production' ? 8080 : 3000;
      this.configSources.webPort = 'default';
    }

    const envBleScan = envNonEmpty('BLE_SCAN_ACTIVE');
    if (envBleScan !== undefined) {
      this.bleScanActive = envBleScan.toLowerCase() === 'true';
      this.configSources.bleScanActive = 'env';
    } else if (yamlCfg.bleScanActive !== undefined) {
      this.bleScanActive = yamlCfg.bleScanActive;
      this.configSources.bleScanActive = 'yaml';
    } else {
      this.bleScanActive = true;
      this.configSources.bleScanActive = 'default';
    }

    this.emitLog(
      'I',
      'config',
      `Załadowano konfigurację '${this.nodeName}' (priorytet: ENV > ${this.yamlFilePresent ? this.configPath : 'brak node.yaml'} > domyślne)`
    );
  }

  inspectHardware() {
    this.bleAdapters = detectBluetoothAdapters();
    let selected: BluetoothAdapterInfo | undefined;

    if (this.configuredAdapterMac) {
      // Konfiguracja po MAC jest nadrzędna — hciN może się zmieniać między restartami hosta
      selected = this.bleAdapters.find((a) => a.mac === this.configuredAdapterMac);
      if (selected) {
        if (this.hciDevice !== selected.hci) {
          this.emitLog(
            'I',
            'bluetooth_proxy',
            `BT_ADAPTER_MAC=${this.configuredAdapterMac} -> interfejs ${selected.hci}`
          );
        }
        this.hciDevice = selected.hci;
      } else {
        const found = this.bleAdapters.map((a) => `${a.hci}:${a.mac || '?'}`).join(', ') || 'brak adapterów';
        this.emitLog(
          'W',
          'bluetooth_proxy',
          `BT_ADAPTER_MAC=${this.configuredAdapterMac} nie pasuje do żadnego adaptera (${found})`
        );
      }
    } else {
      selected = this.bleAdapters.find((a) => a.hci === this.hciDevice);
      if (!selected && this.bleAdapters.length > 0) {
        selected = this.bleAdapters[0];
        this.hciDevice = selected.hci;
        this.emitLog(
          'W',
          'bluetooth_proxy',
          `Brak adaptera ${this.hciDevice} — wybrano ${selected.hci}. Zalecane: ustaw BT_ADAPTER_MAC (MAC nie zmienia się jak hciN).`
        );
      }
    }

    this.bleHardwareDetected = Boolean(selected);
    // Realny MAC wybranego adaptera; nigdy nie wymyślamy adresu (brak = pusty string)
    this.adapterMac = selected?.mac || this.configuredAdapterMac || '';
  }

  emitLog(level: LogLevel, tag: string, message: string) {
    const ts = new Date().toLocaleTimeString('pl-PL', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    const entry: LogEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      ts,
      level,
      tag,
      message,
    };
    this.logs.push(entry);
    if (this.logs.length > 300) this.logs.shift();
    console.log(`[${ts}][${level}][${tag}] ${message}`);
    this.broadcastSse('log', entry);
  }

  broadcastSse(event: string, payload: unknown) {
    const chunk = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of this.sseClients) {
      try {
        res.write(chunk);
      } catch {
        this.sseClients.delete(res);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Real BlueZ Bridge Process (only when physical /sys/class/bluetooth exists)
  // -------------------------------------------------------------------------
  startBlueZBridge() {
    this.stopBlueZBridge();
    const bridgeScript = path.resolve(process.cwd(), 'runtime/ble_bridge.py');
    if (!fs.existsSync(bridgeScript)) return;

    if (!this.bleHardwareDetected) {
      this.bleBridgeActive = false;
      const reason = this.configuredAdapterMac
        ? `BT_ADAPTER_MAC=${this.configuredAdapterMac} nie pasuje do żadnego adaptera na hoście`
        : `Brak fizycznego adaptera Bluetooth (${this.hciDevice}) na tym hoście — zamontuj /var/run/dbus i /sys/class/bluetooth w Dockerze`;
      this.emitLog('W', 'bluetooth_proxy', reason);
      return;
    }

    const pythonBin = fs.existsSync('/opt/venv/bin/python3') ? '/opt/venv/bin/python3' : 'python3';
    try {
      const proc = spawn(pythonBin, [bridgeScript], {
        env: {
          ...process.env,
          RESOLVED_HCI: this.hciDevice,
          NODE_NAME: this.nodeName,
          FRIENDLY_NAME: this.friendlyName,
          NODE_IP: this.nodeIp,
          API_PORT: String(this.apiPort),
          BT_ADAPTER_MAC: this.adapterMac,
          ENABLE_MDNS: String(this.enableMdns),
          ENABLE_PEER_DISCOVERY: String(this.peerDiscovery),
          WEB_PORT: String(this.webPort),
          BLE_SCAN_ACTIVE: String(this.bleScanActive),
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.bleBridgeProc = proc;

      const rl = readline.createInterface({ input: proc.stdout });
      rl.on('line', (line) => {
        try {
          const msg = JSON.parse(line);
          if (msg.event === 'log' && msg.payload) {
            this.emitLog(msg.payload.level || 'I', msg.payload.tag || 'ble', msg.payload.message || '');
          } else if (msg.event === 'ble_ready') {
            this.bleBridgeActive = Boolean(msg.payload?.active);
            this.broadcastSse('status', this.getStatusSnapshot());
          } else if (msg.event === 'ble_adv' && msg.payload) {
            this.recordRealBleAdv(msg.payload);
          } else if (msg.event === 'gatt_state' && msg.payload) {
            const addr = String(msg.payload.address).toUpperCase();
            const dev = this.bleDevices.get(addr);
            if (dev) {
              dev.connected = Boolean(msg.payload.connected);
              this.broadcastSse('ble', Array.from(this.bleDevices.values()));
            }
            this.broadcastConnectionsFree();
          } else if (msg.event === 'gatt_response' && msg.payload) {
            this.handleGattResponse(msg.payload);
          } else if (msg.event === 'peers_update' && msg.payload) {
            this.peers = Array.isArray(msg.payload.peers) ? msg.payload.peers : [];
            this.broadcastSse('status', this.getStatusSnapshot());
          } else if (msg.event === 'gatt_notify_data' && msg.payload) {
            const notifyFrame = esphomeFrame(
              79,
              Buffer.concat([
                pbVarint(1, macToBigInt(String(msg.payload.address))),
                pbVarint(2, Number(msg.payload.handle) || 0),
                pbBytes(3, Buffer.from(String(msg.payload.data || ''), 'hex')),
              ])
            );
            for (const sock of this.apiClients) {
              try {
                sock.write(notifyFrame);
              } catch {
                // ignore
              }
            }
          }
        } catch {
          // ignore non-json stdout
        }
      });

      proc.stderr.on('data', (chunk) => {
        const text = chunk.toString().trim();
        if (text) this.emitLog('W', 'ble_bridge', text);
      });

      proc.on('exit', (code) => {
        this.bleBridgeActive = false;
        this.bleBridgeProc = null;
        if (code !== null && code !== 0) {
          this.emitLog('W', 'ble_bridge', `Proces BlueZ zakończył się kodem ${code}`);
        }
      });
    } catch (err) {
      this.bleBridgeActive = false;
      this.emitLog('W', 'bluetooth_proxy', `Nie można uruchomić mostka BlueZ: ${String(err)}`);
    }
  }

  stopBlueZBridge() {
    if (this.bleBridgeProc) {
      this.bleBridgeProc.kill('SIGTERM');
      this.bleBridgeProc = null;
      this.bleBridgeActive = false;
    }
  }

  sendBridgeCommand(payload: Record<string, unknown>) {
    if (this.bleBridgeProc && !this.bleBridgeProc.killed) {
      this.bleBridgeProc.stdin.write(`${JSON.stringify(payload)}\n`);
    }
  }

  recordRealBleAdv(adv: {
    address: string;
    name: string;
    rssi: number;
    manufacturerId?: string;
    serviceUuids?: string[];
    addressType?: number;
    raw?: string;
  }) {
    const addr = adv.address.toUpperCase();
    this.blePacketsTotal += 1;
    const prev = this.bleDevices.get(addr);
    const updated: RealBleDevice = prev
      ? {
          ...prev,
          name: adv.name && adv.name !== 'Unknown BLE' ? adv.name : prev.name,
          rssi: adv.rssi,
          manufacturerId: adv.manufacturerId || prev.manufacturerId,
          serviceUuids: adv.serviceUuids?.length ? adv.serviceUuids : prev.serviceUuids,
          packets: prev.packets + 1,
          lastSeenMs: Date.now(),
        }
      : {
          address: addr,
          name: adv.name || 'Unknown BLE',
          rssi: adv.rssi,
          manufacturerId: adv.manufacturerId || '',
          serviceUuids: adv.serviceUuids || [],
          packets: 1,
          lastSeenMs: Date.now(),
          connected: false,
        };
    this.bleDevices.set(addr, updated);
    this.broadcastSse('ble', Array.from(this.bleDevices.values()));

    // BluetoothLERawAdvertisementsResponse (93) — tego używa dzisiejszy Home Assistant
    // (bleak_esphome); zawiera surowe dane AD + rssi + typ adresu.
    if (this.bleApiSubscribers.size > 0 && adv.raw) {
      const advMsg = Buffer.concat([
        pbVarint(1, macToBigInt(updated.address)),
        pbSint32(2, updated.rssi),
        pbVarint(3, adv.addressType ?? 1),
        pbBytes(4, Buffer.from(adv.raw, 'hex')),
      ]);
      const frame = esphomeFrame(93, pbBytes(1, advMsg));
      for (const sock of this.bleApiSubscribers) {
        try {
          sock.write(frame);
        } catch {
          this.bleApiSubscribers.delete(sock);
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Real ESPHome Native API TCP Server (Port 6053)
  // -------------------------------------------------------------------------
  startNativeApiServer() {
    const server = net.createServer((socket) => {
      const peer = `${socket.remoteAddress}:${socket.remotePort}`;
      this.apiClients.add(socket);
      this.emitLog('I', 'api', `Połączono klienta Native API (Home Assistant) z ${peer}`);
      this.broadcastSse('status', this.getStatusSnapshot());

      let buf = Buffer.alloc(0);

      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        if (buf.length > MAX_NATIVE_API_BUFFER) {
          this.emitLog('W', 'api', `Klient ${peer} przekroczył limit bufora Native API — rozłączam`);
          socket.destroy();
          return;
        }
        while (buf.length >= 3) {
          const indicator = buf[0];
          if (indicator !== 0x00) {
            this.emitLog('W', 'api', `Otrzymano ramkę szyfrowaną lub nieznaną (0x${indicator.toString(16)}) od ${peer}`);
            socket.end();
            return;
          }
          let offset = 1;
          const readVar = (): number => {
            // -1 = nieprawidłowy varint (>5 bajtów / przekroczony zakres 32-bit)
            let res = 0;
            let shift = 0;
            while (offset < buf.length) {
              const b = buf[offset++];
              res += (b & 0x7f) * 2 ** shift;
              if ((b & 0x80) === 0) return res;
              shift += 7;
              if (shift > 28) return -1;
            }
            return Number.NaN; // niekompletny — czekamy na więcej danych
          };
          const msgLen = readVar();
          const msgType = readVar();
          if (msgLen === -1 || msgType === -1) {
            this.emitLog('W', 'api', `Nieprawidłowa ramka Native API od ${peer} — rozłączam`);
            socket.destroy();
            return;
          }
          if (Number.isNaN(msgLen) || Number.isNaN(msgType) || buf.length < offset + msgLen) {
            break;
          }
          if (msgLen > MAX_NATIVE_API_FRAME) {
            this.emitLog('W', 'api', `Klient ${peer} wysłał ramkę ${msgLen} B (limit ${MAX_NATIVE_API_FRAME} B) — rozłączam`);
            socket.destroy();
            return;
          }
          const payload = buf.subarray(offset, offset + msgLen);
          buf = buf.subarray(offset + msgLen);
          this.handleNativeApiMessage(socket, peer, msgType, payload);
        }
      });

      socket.on('close', () => {
        this.apiClients.delete(socket);
        this.bleApiSubscribers.delete(socket);
        this.connFreeSubscribers.delete(socket);
        this.stateSubscribers.delete(socket);
        this.dropGattRequestsForSocket(socket);
        this.emitLog('I', 'api', `Rozłączono klienta Native API ${peer}`);
        this.broadcastSse('status', this.getStatusSnapshot());
      });

      socket.on('error', () => {
        this.apiClients.delete(socket);
        this.bleApiSubscribers.delete(socket);
        this.connFreeSubscribers.delete(socket);
        this.stateSubscribers.delete(socket);
        this.dropGattRequestsForSocket(socket);
      });
    });

    server.on('error', (err: NodeJS.ErrnoException) => {
      this.apiListening = false;
      this.emitLog('W', 'api', `Port Native API ${this.apiPort} niedostępny: ${err.code || err.message}`);
    });

    server.listen(this.apiPort, '0.0.0.0', () => {
      this.apiListening = true;
      this.emitLog('I', 'api', `ESPHome Native API nasłuchuje na 0.0.0.0:${this.apiPort}`);
    });
  }

  private handleNativeApiMessage(socket: net.Socket, peer: string, msgType: number, payload: Buffer) {
    if (msgType === 1) {
      const resp = Buffer.concat([
        pbVarint(1, 1),
        pbVarint(2, 10),
        pbString(3, `${this.nodeName} (ESPHome ${this.esphomeVersion})`),
        pbString(4, this.nodeName),
      ]);
      socket.write(esphomeFrame(2, resp));
    } else if (msgType === 3) {
      socket.write(esphomeFrame(4, Buffer.alloc(0)));
    } else if (msgType === 5) {
      socket.write(esphomeFrame(6, Buffer.alloc(0)));
      socket.end();
    } else if (msgType === 7) {
      socket.write(esphomeFrame(8, Buffer.alloc(0)));
    } else if (msgType === 9) {
      // DeviceInfoResponse — numeracja pól wg esphome/components/api/api.proto
      const parts: Buffer[] = [
        pbString(2, this.nodeName),
        pbString(3, this.adapterMac),
        pbString(4, this.esphomeVersion),
        pbString(5, 'Docker-Linux'),
        pbString(6, 'ESPHome Node Emulator (Docker)'),
        pbString(8, 'esphome.bluetooth-proxy'),
        pbString(9, this.esphomeVersion),
        pbVarint(10, this.webPort),
        pbString(12, 'ESPHome'),
        pbString(13, this.friendlyName),
        pbVarint(15, this.btProxyFeatures),
      ];
      // pole 16 = suggested_area (HA proponuje ten obszar przy dodawaniu) — tylko gdy ustawione
      if (this.suggestedArea) parts.push(pbString(16, this.suggestedArea));
      parts.push(pbString(18, this.adapterMac));
      socket.write(esphomeFrame(10, Buffer.concat(parts)));
    } else if (msgType === 11) {
      const uptimeSensor = Buffer.concat([
        pbString(1, 'node_uptime'),
        pbVarint(2, 2001),
        pbString(3, 'Czas pracy węzła'),
        pbString(4, `${this.nodeName}_uptime`),
        pbString(6, 's'),
      ]);
      const ramSensor = Buffer.concat([
        pbString(1, 'host_free_ram'),
        pbVarint(2, 2002),
        pbString(3, 'Wolna pamięć RAM'),
        pbString(4, `${this.nodeName}_free_ram`),
        pbString(6, 'MB'),
      ]);
      socket.write(esphomeFrame(16, uptimeSensor));
      socket.write(esphomeFrame(16, ramSensor));
      socket.write(esphomeFrame(19, Buffer.alloc(0)));
    } else if (msgType === 20) {
      this.stateSubscribers.add(socket);
      this.pushSensorStates(socket);
    } else if (msgType === 66) {
      // SubscribeBluetoothLEAdvertisementsRequest — natychmiast odpowiadamy stanem skanera (126)
      const firstSubscribe = !this.bleApiSubscribers.has(socket);
      this.bleApiSubscribers.add(socket);
      this.sendScannerState(socket);
      if (firstSubscribe) {
        this.emitLog('I', 'bluetooth_proxy', `Klient ${peer} zasubskrybował reklamy Bluetooth Proxy`);
      }
    } else if (msgType === 87) {
      this.bleApiSubscribers.delete(socket);
    } else if (msgType === 127) {
      // BluetoothScannerSetModeRequest {mode: 1}
      const mode = Number(pbFieldVarint(pbDecode(payload), 1) ?? 0);
      this.bleScannerActiveMode = mode === 1;
      this.sendBridgeCommand({ action: 'set_scan_mode', active: this.bleScannerActiveMode });
      for (const s of this.bleApiSubscribers) this.sendScannerState(s);
      this.emitLog('I', 'bluetooth_proxy', `Tryb skanowania BLE -> ${this.bleScannerActiveMode ? 'ACTIVE' : 'PASSIVE'}`);
    } else if (msgType === 80) {
      this.connFreeSubscribers.add(socket);
      this.sendConnectionsFree(socket);
    } else if (msgType === 68) {
      // BluetoothDeviceRequest: connect / disconnect / clear cache
      const fields = pbDecode(payload);
      const addrBig = pbFieldVarint(fields, 1) ?? 0n;
      const address = bigIntToMac(addrBig);
      const reqType = Number(pbFieldVarint(fields, 2) ?? 0);
      if (reqType === 1) {
        // DISCONNECT
        this.gattRequest(socket, 'gatt_disconnect', { address });
      } else if (reqType === 6) {
        // CLEAR_CACHE
        socket.write(esphomeFrame(88, Buffer.concat([pbVarint(1, addrBig), pbVarint(2, 1)])));
      } else if (reqType === 2 || reqType === 3) {
        // PAIR / UNPAIR — nieobsługiwane (flaga PAIRING nie jest zgłaszana)
        const t = reqType === 2 ? 85 : 86;
        socket.write(esphomeFrame(t, Buffer.concat([pbVarint(1, addrBig), pbVarint(2, 0), pbSint32(3, 1)])));
      } else {
        // CONNECT / CONNECT_V3_WITH_CACHE / CONNECT_V3_WITHOUT_CACHE
        this.gattRequest(socket, 'gatt_connect', { address });
      }
    } else if (msgType === 70) {
      const address = bigIntToMac(pbFieldVarint(pbDecode(payload), 1) ?? 0n);
      this.gattRequest(socket, 'gatt_get_services', { address });
    } else if (msgType === 73) {
      const fields = pbDecode(payload);
      const address = bigIntToMac(pbFieldVarint(fields, 1) ?? 0n);
      const handle = Number(pbFieldVarint(fields, 2) ?? 0);
      this.gattRequest(socket, 'gatt_read', { address, handle }, handle);
    } else if (msgType === 75) {
      const fields = pbDecode(payload);
      const address = bigIntToMac(pbFieldVarint(fields, 1) ?? 0n);
      const handle = Number(pbFieldVarint(fields, 2) ?? 0);
      const wantResponse = Number(pbFieldVarint(fields, 3) ?? 0) !== 0;
      const data = pbFieldBytes(fields, 4) ?? Buffer.alloc(0);
      this.gattRequest(
        socket,
        'gatt_write',
        { address, handle, data: data.toString('hex'), response: wantResponse },
        handle
      );
    } else if (msgType === 76) {
      const fields = pbDecode(payload);
      const address = bigIntToMac(pbFieldVarint(fields, 1) ?? 0n);
      const handle = Number(pbFieldVarint(fields, 2) ?? 0);
      this.gattRequest(socket, 'gatt_read_desc', { address, handle }, handle);
    } else if (msgType === 77) {
      const fields = pbDecode(payload);
      const address = bigIntToMac(pbFieldVarint(fields, 1) ?? 0n);
      const handle = Number(pbFieldVarint(fields, 2) ?? 0);
      const data = pbFieldBytes(fields, 3) ?? Buffer.alloc(0);
      this.gattRequest(socket, 'gatt_write_desc', { address, handle, data: data.toString('hex') }, handle);
    } else if (msgType === 78) {
      const fields = pbDecode(payload);
      const address = bigIntToMac(pbFieldVarint(fields, 1) ?? 0n);
      const handle = Number(pbFieldVarint(fields, 2) ?? 0);
      const enable = Number(pbFieldVarint(fields, 3) ?? 0) !== 0;
      this.gattRequest(socket, 'gatt_notify', { address, handle, enable }, handle);
    }
  }

  private sendScannerState(socket: net.Socket) {
    // BluetoothScannerStateResponse (126): state RUNNING=2 gdy skaner działa, inaczej STOPPED=5
    const state = this.bleBridgeActive && this.bleScanActive ? 2 : 5;
    const mode = this.bleScannerActiveMode ? 1 : 0;
    try {
      socket.write(
        esphomeFrame(
          126,
          Buffer.concat([pbVarint(1, state), pbVarint(2, mode), pbVarint(3, mode)])
        )
      );
    } catch {
      // ignore
    }
  }

  private sendConnectionsFree(socket: net.Socket) {
    const allocated = Array.from(this.bleDevices.values())
      .filter((d) => d.connected)
      .map((d) => macToBigInt(d.address));
    const free = Math.max(0, this.maxBleConnections - allocated.length);
    const parts: Buffer[] = [pbVarint(1, free), pbVarint(2, this.maxBleConnections)];
    if (allocated.length > 0) parts.push(pbPackedUint64(3, allocated));
    try {
      socket.write(esphomeFrame(81, Buffer.concat(parts)));
    } catch {
      // ignore
    }
  }

  private broadcastConnectionsFree() {
    for (const sock of this.connFreeSubscribers) {
      if (sock.destroyed) {
        this.connFreeSubscribers.delete(sock);
        continue;
      }
      this.sendConnectionsFree(sock);
    }
  }

  private dropGattRequestsForSocket(socket: net.Socket) {
    for (const [rid, req] of this.pendingGattRequests.entries()) {
      if (req.socket === socket) this.pendingGattRequests.delete(rid);
    }
  }

  private gattRequest(
    socket: net.Socket,
    action: string,
    args: Record<string, unknown>,
    handle?: number
  ) {
    const address = String(args.address ?? '').toUpperCase();
    const addrBig = macToBigInt(address);
    const bridgeOk = this.bleBridgeProc && !this.bleBridgeProc.killed;
    if (!bridgeOk) {
      if (action === 'gatt_connect' || action === 'gatt_disconnect') {
        socket.write(
          esphomeFrame(
            69,
            Buffer.concat([pbVarint(1, addrBig), pbVarint(2, 0), pbVarint(3, 0), pbSint32(4, -19)])
          )
        );
      } else {
        socket.write(
          esphomeFrame(
            82,
            Buffer.concat([pbVarint(1, addrBig), pbVarint(2, handle ?? 0), pbSint32(3, -19)])
          )
        );
      }
      return;
    }
    const rid = `${Date.now().toString(36)}-${this.gattRid++}`;
    this.pendingGattRequests.set(rid, { socket, action, address, handle });
    this.sendBridgeCommand({ action, rid, ...args });
  }

  private handleGattResponse(p: {
    rid?: string;
    ok?: boolean;
    connected?: boolean;
    mtu?: number;
    error_code?: number;
    handle?: number;
    data?: string;
    services?: Array<{
      uuid: string;
      handle: number;
      characteristics?: Array<{
        uuid: string;
        handle: number;
        properties?: number;
        descriptors?: Array<{ uuid: string; handle: number }>;
      }>;
    }>;
  }) {
    const pending = p.rid ? this.pendingGattRequests.get(String(p.rid)) : undefined;
    if (!pending) return;
    this.pendingGattRequests.delete(String(p.rid));
    const sock = pending.socket;
    if (sock.destroyed) return;
    const addrBig = macToBigInt(pending.address);
    const handle = Number(p.handle ?? pending.handle ?? 0);
    const errCode = Number(p.error_code ?? -1);

    if (pending.action === 'gatt_connect' || pending.action === 'gatt_disconnect') {
      const ok = Boolean(p.ok);
      const connected =
        p.connected !== undefined ? Boolean(p.connected) : ok && pending.action === 'gatt_connect';
      try {
        sock.write(
          esphomeFrame(
            69,
            Buffer.concat([
              pbVarint(1, addrBig),
              pbVarint(2, connected ? 1 : 0),
              pbVarint(3, connected ? Number(p.mtu || 23) : 0),
              pbSint32(4, ok || p.connected === false ? 0 : errCode),
            ])
          )
        );
      } catch {
        // ignore
      }
      if (pending.action === 'gatt_connect') {
        this.emitLog(
          ok ? 'I' : 'W',
          'bluetooth_proxy',
          ok
            ? `GATT: połączono z ${pending.address} (MTU ${Number(p.mtu || 23)})`
            : `GATT: nie udało się połączyć z ${pending.address} (błąd ${errCode})`
        );
      }
      this.broadcastConnectionsFree();
      return;
    }

    if (!p.ok) {
      try {
        sock.write(
          esphomeFrame(
            82,
            Buffer.concat([pbVarint(1, addrBig), pbVarint(2, handle), pbSint32(3, errCode)])
          )
        );
      } catch {
        // ignore
      }
      return;
    }

    try {
      if (pending.action === 'gatt_get_services') {
        const serviceMsgs = (p.services || []).map((svc) => this.pbGattService(svc));
        sock.write(
          esphomeFrame(71, Buffer.concat([pbVarint(1, addrBig), ...serviceMsgs.map((m) => pbBytes(2, m))]))
        );
        sock.write(esphomeFrame(72, pbVarint(1, addrBig)));
      } else if (pending.action === 'gatt_read' || pending.action === 'gatt_read_desc') {
        sock.write(
          esphomeFrame(
            74,
            Buffer.concat([
              pbVarint(1, addrBig),
              pbVarint(2, handle),
              pbBytes(3, Buffer.from(String(p.data || ''), 'hex')),
            ])
          )
        );
      } else if (pending.action === 'gatt_write' || pending.action === 'gatt_write_desc') {
        sock.write(esphomeFrame(83, Buffer.concat([pbVarint(1, addrBig), pbVarint(2, handle)])));
      } else if (pending.action === 'gatt_notify') {
        sock.write(esphomeFrame(84, Buffer.concat([pbVarint(1, addrBig), pbVarint(2, handle)])));
      }
    } catch {
      // ignore
    }
  }

  private pbGattService(svc: {
    uuid: string;
    handle: number;
    characteristics?: Array<{
      uuid: string;
      handle: number;
      properties?: number;
      descriptors?: Array<{ uuid: string; handle: number }>;
    }>;
  }): Buffer {
    const parts: Buffer[] = [];
    const su = uuidToShortOrSplit(svc.uuid);
    if (su.short) parts.push(pbVarint(4, su.short));
    else parts.push(pbPackedUint64(1, [su.high!, su.low!]));
    parts.push(pbVarint(2, svc.handle));
    for (const ch of svc.characteristics || []) {
      const cparts: Buffer[] = [];
      const cu = uuidToShortOrSplit(ch.uuid);
      if (cu.short) cparts.push(pbVarint(5, cu.short));
      else cparts.push(pbPackedUint64(1, [cu.high!, cu.low!]));
      cparts.push(pbVarint(2, ch.handle));
      cparts.push(pbVarint(3, Number(ch.properties || 0)));
      for (const d of ch.descriptors || []) {
        const dparts: Buffer[] = [];
        const du = uuidToShortOrSplit(d.uuid);
        if (du.short) dparts.push(pbVarint(3, du.short));
        else dparts.push(pbPackedUint64(1, [du.high!, du.low!]));
        dparts.push(pbVarint(2, d.handle));
        cparts.push(pbBytes(4, Buffer.concat(dparts)));
      }
      parts.push(pbBytes(3, Buffer.concat(cparts)));
    }
    return Buffer.concat(parts);
  }

  private pushSensorStates(socket: net.Socket) {
    const uptimeSec = Math.floor((Date.now() - this.startedAtMs) / 1000);
    const freeRamMb = Math.round(os.freemem() / (1024 * 1024));
    try {
      socket.write(esphomeFrame(25, Buffer.concat([pbVarint(1, 2001), pbFloat(2, uptimeSec)])));
      socket.write(esphomeFrame(25, Buffer.concat([pbVarint(1, 2002), pbFloat(2, freeRamMb)])));
    } catch {
      this.stateSubscribers.delete(socket);
    }
  }

  // Stan sensorów (uptime, wolny RAM) wysyłany cyklicznie subskrybentom — HA widzi aktualny czas pracy
  startStateBroadcast() {
    const timer = setInterval(() => {
      for (const socket of this.stateSubscribers) {
        if (socket.destroyed) {
          this.stateSubscribers.delete(socket);
          continue;
        }
        this.pushSensorStates(socket);
      }
    }, 10_000);
    timer.unref?.();
  }

  // -------------------------------------------------------------------------
  // Real ESPHome Native OTA TCP Server (Port 3232)
  // -------------------------------------------------------------------------
  startNativeOtaServer() {
    const server = net.createServer((socket) => {
      const peer = `${socket.remoteAddress}:${socket.remotePort}`;
      this.emitLog('I', 'ota', `Przychodzące połączenie ESPHome OTA (3232) z ${peer}`);
      socket.setTimeout(120_000, () => {
        this.emitLog('W', 'ota', `Przekroczono czas transmisji OTA (${peer}) — zamykam`);
        socket.destroy();
      });

      let stage: 'magic' | 'features' | 'size' | 'md5' | 'data' = 'magic';
      let buf = Buffer.alloc(0);
      let expectedSize = 0;
      const chunks: Buffer[] = [];
      let receivedBytes = 0;

      socket.on('data', async (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        if (buf.length + receivedBytes > MAX_OTA_PAYLOAD + 1024 * 1024) {
          this.emitLog('W', 'ota', `Klient OTA ${peer} przekroczył limit ${MAX_OTA_PAYLOAD} B — zamykam`);
          socket.destroy();
          return;
        }

        if (stage === 'magic' && buf.length >= 5) {
          const magic = buf.subarray(0, 5);
          buf = buf.subarray(5);
          if (!magic.equals(Buffer.from([0x6c, 0x26, 0xf7, 0x5c, 0x45]))) {
            socket.write(Buffer.from([0x80]));
            socket.end();
            return;
          }
          socket.write(Buffer.from([0x00, 0x02]));
          stage = 'features';
        }

        if (stage === 'features' && buf.length >= 1) {
          buf = buf.subarray(1);
          socket.write(Buffer.from([0x02]));
          stage = 'size';
        }

        if (stage === 'size' && buf.length >= 4) {
          expectedSize = buf.readUInt32BE(0);
          buf = buf.subarray(4);
          if (expectedSize <= 0 || expectedSize > MAX_OTA_PAYLOAD) {
            socket.write(Buffer.from([0x84]));
            socket.end();
            return;
          }
          socket.write(Buffer.from([0x03]));
          stage = 'md5';
        }

        if (stage === 'md5' && buf.length >= 32) {
          buf = buf.subarray(32);
          socket.write(Buffer.from([0x04]));
          stage = 'data';
        }

        if (stage === 'data' && buf.length > 0) {
          chunks.push(buf);
          receivedBytes += buf.length;
          buf = Buffer.alloc(0);

          if (receivedBytes >= expectedSize) {
            const full = Buffer.concat(chunks).subarray(0, expectedSize);
            await this.applyOtaPayload(full, 'ota_3232_upload.bin', 'Native OTA (3232)');
            socket.write(Buffer.from([0x05, 0x06]));
            socket.end();
          }
        }
      });

      socket.on('error', () => {});
    });

    server.on('error', (err: NodeJS.ErrnoException) => {
      this.otaListening = false;
      this.emitLog('W', 'ota', `Port OTA ${this.otaPort} niedostępny: ${err.code || err.message}`);
    });

    server.listen(this.otaPort, '0.0.0.0', () => {
      this.otaListening = true;
      this.emitLog('I', 'ota', `ESPHome OTA TCP nasłuchuje na 0.0.0.0:${this.otaPort}`);
    });
  }

  async applyOtaPayload(
    data: Buffer,
    rawFilename: string,
    method: OtaRecord['method']
  ): Promise<OtaRecord> {
    const safeName = path.basename(rawFilename).replace(/[^a-zA-Z0-9._-]/g, '_') || 'update.bin';
    const sha256 = crypto.createHash('sha256').update(data).digest('hex');
    const savedPath = path.resolve(this.otaDir, `${Date.now()}_${safeName}`);
    if (!savedPath.startsWith(path.resolve(this.otaDir) + path.sep)) {
      throw new Error('Nieprawidłowa ścieżka docelowa pliku OTA.');
    }
    await fsp.writeFile(savedPath, data);

    let yamlReloaded = false;
    const lower = safeName.toLowerCase();
    if (lower.endsWith('.yaml') || lower.endsWith('.yml')) {
      const text = data.toString('utf8');
      if (text.includes('esphome:') || text.includes('bluetooth_proxy:')) {
        await fsp.writeFile(this.configPath, text, 'utf8');
        this.resolveConfiguration(true);
        yamlReloaded = true;
      }
    }

    const record: OtaRecord = {
      id: `ota-${Date.now()}`,
      ts: new Date().toLocaleTimeString('pl-PL', {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      }),
      filename: safeName,
      method,
      sizeBytes: data.length,
      sha256,
      yamlReloaded,
    };

    this.otaHistory.unshift(record);
    if (this.otaHistory.length > 30) this.otaHistory.pop();

    this.emitLog(
      'I',
      'ota',
      `Zastosowano aktualizację ${method}: ${safeName} (${data.length} B, sha256=${sha256.slice(0, 12)}, yaml=${yamlReloaded})`
    );
    this.broadcastSse('ota', record);
    this.broadcastSse('status', this.getStatusSnapshot());
    return record;
  }

  getStatusSnapshot() {
    const uptimeSeconds = Math.floor((Date.now() - this.startedAtMs) / 1000);
    const totalRamMb = Math.round(os.totalmem() / (1024 * 1024));
    const freeRamMb = Math.round(os.freemem() / (1024 * 1024));
    const cpuTempC = readHostCpuTempC();
    const loadAvg = os.loadavg().map((n) => Number(n.toFixed(2)));
    const devices = Array.from(this.bleDevices.values()).sort((a, b) => b.lastSeenMs - a.lastSeenMs);
    const activeGattSlots = devices.filter((d) => d.connected).length;

    return {
      nodeName: this.nodeName,
      friendlyName: this.friendlyName,
      esphomeVersion: this.esphomeVersion,
      esphomeMode: this.esphomeMode,
      suggestedArea: this.suggestedArea,
      peerDiscoveryEnabled: this.peerDiscovery,
      peers: this.peers.filter((p) => p && p.name && p.name !== this.nodeName),
      nodeIp: this.nodeIp,
      timezone: this.timezone,
      uptimeSeconds,
      startedAt: new Date(this.startedAtMs).toISOString(),
      configPath: this.configPath,
      yamlFilePresent: this.yamlFilePresent,
      configSources: this.configSources,
      ports: {
        api: this.apiPort,
        ota: this.otaPort,
        web: this.webPort,
      },
      services: {
        apiListening: this.apiListening,
        otaListening: this.otaListening,
        apiClients: this.apiClients.size,
        bleSubscribers: this.bleApiSubscribers.size,
        mdnsEnabled: this.enableMdns,
        otaPasswordProtected: Boolean(this.otaPassword),
        webAuthEnabled: this.webAuth.enabled,
      },
      bluetooth: {
        hciDevice: this.hciDevice,
        adapterMac: this.adapterMac,
        configuredAdapterMac: this.configuredAdapterMac,
        hardwareDetected: this.bleHardwareDetected,
        scannerRunning: this.bleBridgeActive && this.bleScanActive,
        scanActive: this.bleScanActive,
        availableAdapters: this.bleAdapters,
        maxGattSlots: this.maxBleConnections,
        activeGattSlots,
        packetsTotal: this.blePacketsTotal,
        devices,
      },
      host: {
        hostname: os.hostname(),
        platform: `${os.platform()} ${os.arch()}`,
        kernel: os.release(),
        cpuTempC,
        freeRamMb,
        totalRamMb,
        loadAvg,
        hostUptimeSeconds: Math.floor(os.uptime()),
      },
      otaHistory: this.otaHistory,
    };
  }
}

// ---------------------------------------------------------------------------
// Express HTTP Server + Optional Auth + ESPHome Web Endpoints + Vite Middleware
// ---------------------------------------------------------------------------
async function startServer() {
  const webAuth = new OptionalWebAuth();
  const node = new EspHomeNodeRuntime(webAuth);
  const app = express();
  const isProd = process.env.NODE_ENV === 'production';
  const allowUnauthOta = (process.env.OTA_ALLOW_UNAUTHENTICATED || 'false').toLowerCase() === 'true';

  // BEZ trust proxy: panel stoi w sieci LAN (network_mode: host) i nie ma reverse proxy;
  // zaufanie X-Forwarded-For pozwalało podszyć się pod inny adres w liczniku nieudanych logowań.
  app.use(express.json({ limit: '8mb' }));

  // Minimal public health endpoint for Docker HEALTHCHECK
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // Public auth status & login/logout endpoints
  app.get('/api/auth/status', (req, res) => {
    const session = webAuth.verifyBearerHeader(req.header('authorization'));
    res.json({
      authEnabled: webAuth.enabled,
      authenticated: Boolean(session),
      username: session ? session.username : null,
      nodeName: node.nodeName,
    });
  });

  app.post('/api/auth/login', (req, res) => {
    const username = typeof req.body?.username === 'string' ? req.body.username : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const ip = req.socket.remoteAddress || 'unknown';
    const result = webAuth.login(ip, username, password);
    if (!result.ok) {
      node.emitLog('W', 'auth', `Nieudane logowanie do panelu webowego z ${ip}`);
      res.status(result.status).json({ error: result.error });
      return;
    }
    node.emitLog('I', 'auth', `Zalogowano użytkownika '${result.username}' do panelu webowego`);
    res.json({ ok: true, token: result.token, username: result.username });
  });

  app.post('/api/auth/logout', (req, res) => {
    webAuth.logout(req.header('authorization'));
    res.json({ ok: true });
  });

  // Auth middleware protecting all node management APIs when WEB_AUTH_USER & WEB_AUTH_PASSWORD are set
  const requireWebAuth: express.RequestHandler = (req, res, next) => {
    const session = webAuth.verifyBearerHeader(req.header('authorization'));
    if (!session) {
      res.status(401).json({ error: 'Wymagane logowanie do panelu webowego.' });
      return;
    }
    next();
  };

  app.get('/api/status', requireWebAuth, (_req, res) => {
    res.json(node.getStatusSnapshot());
  });

  app.get('/api/logs', requireWebAuth, (_req, res) => {
    res.json({ logs: node.logs });
  });

  app.get('/events', requireWebAuth, (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    node.sseClients.add(res);
    res.write(`event: status\ndata: ${JSON.stringify(node.getStatusSnapshot())}\n\n`);

    const keepAlive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(keepAlive);
      }
    }, 15000);

    req.on('close', () => {
      clearInterval(keepAlive);
      node.sseClients.delete(res);
    });
  });

  app.get('/api/config/yaml', requireWebAuth, async (_req, res) => {
    try {
      const content = fs.existsSync(node.configPath)
        ? await fsp.readFile(node.configPath, 'utf8')
        : '';
      res.json({ path: node.configPath, content });
    } catch (err) {
      res.status(500).json({ error: String(err) });
    }
  });

  app.post(
    '/update',
    requireWebAuth,
    express.raw({ type: '*/*', limit: '32mb' }),
    async (req, res) => {
      if (!webAuth.enabled && !node.otaPassword && !allowUnauthOta) {
        node.emitLog(
          'W',
          'ota',
          'Odrzucono Web OTA — brak jakiejkolwiek ochrony (WEB_AUTH_USER/WEB_AUTH_PASSWORD i OTA_PASSWORD puste)'
        );
        res.status(403).json({
          error:
            'OTA zablokowane: ustaw WEB_AUTH_USER+WEB_AUTH_PASSWORD albo OTA_PASSWORD (lub świadomie OTA_ALLOW_UNAUTHENTICATED=true).',
        });
        return;
      }

      const providedPass = String(req.header('x-ota-password') || '');
      if (node.otaPassword && !safeCompareStrings(providedPass, node.otaPassword)) {
        node.emitLog('W', 'ota', 'Odrzucono Web OTA — nieprawidłowe hasło OTA_PASSWORD');
        res.status(401).json({ error: 'Nieprawidłowe hasło OTA_PASSWORD.' });
        return;
      }

      let filename = String(req.header('x-ota-filename') || 'node.yaml');
      let payloadBuf: Buffer;

      if (Buffer.isBuffer(req.body)) {
        payloadBuf = req.body;
      } else if (req.body && typeof req.body === 'object' && typeof req.body.content === 'string') {
        filename = typeof req.body.filename === 'string' ? req.body.filename : filename;
        payloadBuf = Buffer.from(req.body.content, 'utf8');
      } else {
        res.status(400).json({ error: 'Brak zawartości pliku do aktualizacji OTA.' });
        return;
      }

      if (payloadBuf.length === 0) {
        res.status(400).json({ error: 'Przesłany plik OTA jest pusty.' });
        return;
      }

      const record = await node.applyOtaPayload(payloadBuf, filename, 'Web OTA (/update)');
      res.json({ ok: true, record, status: node.getStatusSnapshot() });
    }
  );

  app.post('/api/ble/scan', requireWebAuth, (req, res) => {
    const next = typeof req.body?.active === 'boolean' ? req.body.active : !node.bleScanActive;
    node.bleScanActive = next;
    node.sendBridgeCommand({ action: 'set_scan', active: next });
    node.emitLog('I', 'bluetooth_proxy', `Przełączono skanowanie BLE -> ${next ? 'ON' : 'OFF'}`);
    node.broadcastSse('status', node.getStatusSnapshot());
    res.json({ scanActive: node.bleScanActive });
  });

  app.post('/api/ble/rescan', requireWebAuth, (_req, res) => {
    node.bleDevices.clear();
    node.inspectHardware();
    if (node.bleHardwareDetected && !node.bleBridgeActive) {
      node.startBlueZBridge();
    }
    node.emitLog('I', 'bluetooth_proxy', `Odświeżono listę adapterów Bluetooth i wyczyszczono bufor BLE`);
    node.broadcastSse('ble', []);
    node.broadcastSse('status', node.getStatusSnapshot());
    res.json({ ok: true });
  });

  app.post('/api/ble/gatt', requireWebAuth, (req, res) => {
    const address = typeof req.body?.address === 'string' ? req.body.address.trim().toUpperCase() : '';
    const connect = Boolean(req.body?.connect);
    if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(address)) {
      res.status(400).json({ error: 'Nieprawidłowy adres MAC urządzenia BLE.' });
      return;
    }
    node.sendBridgeCommand({ action: connect ? 'gatt_connect' : 'gatt_disconnect', address });
    res.json({ ok: true });
  });

  app.post('/api/node/restart', requireWebAuth, (_req, res) => {
    node.startedAtMs = Date.now();
    node.bleDevices.clear();
    node.resolveConfiguration();
    node.inspectHardware();
    node.startBlueZBridge();
    node.emitLog('W', 'app', `Wykonano soft-restart węzła '${node.nodeName}'`);
    node.broadcastSse('status', node.getStatusSnapshot());
    res.json({ ok: true });
  });

  node.startNativeApiServer();
  node.startNativeOtaServer();
  node.startStateBroadcast();
  node.startBlueZBridge();

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const httpServer = app.listen(node.webPort, '0.0.0.0', () => {
    node.emitLog(
      'I',
      'web_server',
      `Panel webowy nasłuchuje na http://${node.nodeIp}:${node.webPort} (logowanie: ${webAuth.enabled ? 'aktywne' : 'wyłączone'})`
    );
  });
  httpServer.on('error', (err: NodeJS.ErrnoException) => {
    node.emitLog(
      'E',
      'web_server',
      `Nie można otworzyć portu panelu ${node.webPort} (${err.code || err.message}). Zmień WEB_PORT w ENV lub zwolnij port — kończę pracę.`
    );
    process.exit(1);
  });
}

startServer();
