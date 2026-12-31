export type NavSection = 'status' | 'bluetooth' | 'logs' | 'ota';

export type LogLevel = 'D' | 'I' | 'W' | 'E';

export type ConfigSource = 'env' | 'yaml' | 'default';

export interface LogEntry {
  id: string;
  ts: string;
  level: LogLevel;
  tag: string;
  message: string;
}

export interface BluetoothAdapterInfo {
  hci: string;
  mac: string;
  bus: string;
  driver: string;
  product: string;
  type: string;
}

export interface BleDevice {
  address: string;
  name: string;
  rssi: number;
  manufacturerId: string;
  serviceUuids: string[];
  packets: number;
  lastSeenMs: number;
  connected: boolean;
}

export interface OtaRecord {
  id: string;
  ts: string;
  filename: string;
  method: 'Web OTA (/update)' | 'Native OTA (3232)';
  sizeBytes: number;
  sha256: string;
  yamlReloaded: boolean;
}

export interface AuthState {
  authEnabled: boolean;
  authenticated: boolean;
  username: string | null;
  nodeName?: string;
}

export interface PeerNode {
  name: string;
  friendly?: string;
  host?: string;
  ip: string;
  webPort: number;
  apiPort?: number;
  version?: string;
}

export interface NodeStatus {
  nodeName: string;
  friendlyName: string;
  esphomeVersion: string;
  esphomeMode: string;
  nodeIp: string;
  timezone: string;
  uptimeSeconds: number;
  startedAt?: string;
  suggestedArea?: string;
  peerDiscoveryEnabled?: boolean;
  peers?: PeerNode[];
  configPath: string;
  yamlFilePresent: boolean;
  configSources: Record<string, ConfigSource>;
  ports: {
    api: number;
    ota: number;
    web: number;
  };
  services: {
    apiListening: boolean;
    otaListening: boolean;
    apiClients: number;
    bleSubscribers: number;
    mdnsEnabled: boolean;
    otaPasswordProtected: boolean;
    webAuthEnabled: boolean;
  };
  bluetooth: {
    hciDevice: string;
    adapterMac: string;
    configuredAdapterMac?: string;
    hardwareDetected: boolean;
    scannerRunning: boolean;
    scanActive: boolean;
    availableAdapters: BluetoothAdapterInfo[];
    maxGattSlots: number;
    activeGattSlots: number;
    packetsTotal: number;
    devices: BleDevice[];
  };
  host: {
    hostname: string;
    platform: string;
    kernel: string;
    cpuTempC: number | null;
    freeRamMb: number;
    totalRamMb: number;
    loadAvg: number[];
    hostUptimeSeconds: number;
  };
  otaHistory: OtaRecord[];
}
