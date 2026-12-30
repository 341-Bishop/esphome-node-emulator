import type { ConfigSource, NavSection, NodeStatus } from '../types/esphome';

interface NodePanelViewProps {
  status: NodeStatus;
  onNavigate: (section: NavSection) => void;
}

function formatDuration(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function sourceLabel(src?: ConfigSource): string {
  if (src === 'env') return 'ENV';
  if (src === 'yaml') return 'node.yaml';
  return 'domyślne';
}

export function NodePanelView({ status, onNavigate }: NodePanelViewProps) {
  const usedRamMb = Math.max(0, status.host.totalRamMb - status.host.freeRamMb);

  const serviceRows = [
    {
      name: 'ESPHome Native API',
      endpoint: `TCP 0.0.0.0:${status.ports.api}`,
      state: status.services.apiListening ? 'Nasłuchuje' : 'Nieaktywny',
      ok: status.services.apiListening,
      detail: `Połączeni klienci HA: ${status.services.apiClients} · Subskrybenci BLE: ${status.services.bleSubscribers}`,
    },
    {
      name: 'Bluetooth Proxy v2 (BlueZ)',
      endpoint: `${status.bluetooth.hciDevice} · ${status.bluetooth.adapterMac || 'MAC nieznany'}`,
      state: status.bluetooth.hardwareDetected
        ? status.bluetooth.scannerRunning
          ? 'Aktywny'
          : 'Wstrzymany'
        : 'Brak dongla HCI',
      ok: status.bluetooth.hardwareDetected && status.bluetooth.scannerRunning,
      detail: status.bluetooth.hardwareDetected
        ? `Adaptery na hoście: ${status.bluetooth.availableAdapters.length} · Sloty GATT: ${status.bluetooth.activeGattSlots}/${status.bluetooth.maxGattSlots}`
        : 'Zamontuj /var/run/dbus i /sys/class/bluetooth w docker-compose.yml',
    },
    {
      name: 'ESPHome Native OTA',
      endpoint: `TCP 0.0.0.0:${status.ports.ota}`,
      state: status.services.otaListening ? 'Gotowy' : 'Nieaktywny',
      ok: status.services.otaListening,
      detail: status.services.otaPasswordProtected
        ? 'Wymagane hasło OTA_PASSWORD'
        : 'Otwarty w sieci lokalnej (brak OTA_PASSWORD)',
    },
    {
      name: 'Panel Systemowy i Web OTA',
      endpoint: `${status.nodeIp}:${status.ports.web}`,
      state: status.services.webAuthEnabled ? 'Chroniony hasłem' : 'Otwarty (LAN)',
      ok: true,
      detail: status.services.webAuthEnabled
        ? 'Logowanie aktywne (WEB_AUTH_USER / WEB_AUTH_PASSWORD)'
        : 'Aby włączyć logowanie, ustaw WEB_AUTH_USER i WEB_AUTH_PASSWORD w compose',
    },
    {
      name: 'Rozgłaszanie mDNS (_esphomelib._tcp)',
      endpoint: `${status.nodeName}.local`,
      state: status.services.mdnsEnabled ? 'Włączone' : 'Wyłączone',
      ok: status.services.mdnsEnabled,
      detail: `Tryb uruchomieniowy: ${status.esphomeMode}`,
    },
  ];

  const hostRows = [
    {
      label: 'Nazwa węzła (NODE_NAME)',
      value: status.nodeName,
      source: sourceLabel(status.configSources.nodeName),
    },
    {
      label: 'Nazwa przyjazna (FRIENDLY_NAME)',
      value: status.friendlyName,
      source: sourceLabel(status.configSources.friendlyName),
    },
    {
      label: 'Plik konfiguracji YAML',
      value: status.yamlFilePresent ? status.configPath : 'Brak pliku (tylko ENV)',
      source: 'priorytet: ENV > node.yaml',
    },
    {
      label: 'Adres IP (NODE_IP) i Strefa (TZ)',
      value: `${status.nodeIp} · ${status.timezone}`,
      source: sourceLabel(status.configSources.nodeIp),
    },
    {
      label: 'Obszar HA (SUGGESTED_AREA)',
      value: status.suggestedArea || '— (brak; HA nie zaproponuje obszaru)',
      source: sourceLabel(status.configSources.suggestedArea),
    },
    {
      label: 'Hostname i System',
      value: `${status.host.hostname} · ${status.host.platform} (${status.host.kernel})`,
      source: 'host',
    },
    {
      label: 'Pamięć RAM hosta (wolna / łącznie)',
      value: `${status.host.freeRamMb} MB / ${status.host.totalRamMb} MB (użyte ${usedRamMb} MB)`,
      source: 'host',
    },
    {
      label: 'Obciążenie CPU (Load Avg 1m / 5m / 15m)',
      value: status.host.loadAvg.join(' / '),
      source: 'host',
    },
    {
      label: 'Temperatura CPU (/sys/class/thermal)',
      value: status.host.cpuTempC !== null ? `${status.host.cpuTempC} °C` : 'Niedostępna w tym kontenerze',
      source: 'host',
    },
  ];

  return (
    <div className="space-y-8">
      <div className="space-y-1.5">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          {status.friendlyName}
        </h1>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 font-mono tabular-nums">
          <span>Węzeł: {status.nodeName}</span>
          <span aria-hidden="true">·</span>
          <span>ESPHome {status.esphomeVersion}</span>
          <span aria-hidden="true">·</span>
          <span>IP: {status.nodeIp}</span>
          <span aria-hidden="true">·</span>
          <span>Strefa: {status.timezone}</span>
        </div>
      </div>

      {/* 4-column Real Metrics Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="text-xs font-medium text-slate-500">Czas pracy węzła (od startu kontenera)</div>
          <div className="mt-2 text-xl font-semibold font-mono tabular-nums text-slate-900">
            {formatDuration(status.uptimeSeconds)}
          </div>
          <div className="mt-1.5 text-xs text-slate-500">
            Host (serwer): <span className="font-mono tabular-nums">{formatDuration(status.host.hostUptimeSeconds)}</span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="text-xs font-medium text-slate-500">Native API (Port {status.ports.api})</div>
          <div className="mt-2 text-xl font-semibold font-mono tabular-nums text-slate-900">
            {status.services.apiClients} kl.
          </div>
          <div className="mt-1.5 text-xs text-slate-500">
            Status: <span className="font-medium text-slate-800">{status.services.apiListening ? 'Nasłuchuje' : 'Zatrzymany'}</span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="text-xs font-medium text-slate-500">Dongle Bluetooth (HCI)</div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="text-xl font-semibold font-mono tabular-nums text-slate-900">
              {status.bluetooth.availableAdapters.length} wykryte
            </span>
            <button
              type="button"
              onClick={() => onNavigate('bluetooth')}
              className="text-xs font-medium text-sky-700 hover:underline whitespace-nowrap shrink-0"
            >
              Lista MAC
            </button>
          </div>
          <div className="mt-1.5 text-xs text-slate-500 font-mono truncate">
            {status.bluetooth.hciDevice} · {status.bluetooth.devices.length} urz. BLE
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="text-xs font-medium text-slate-500">Aktualizacje OTA</div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="text-xl font-semibold font-mono tabular-nums text-slate-900">
              Port {status.ports.ota}
            </span>
            <button
              type="button"
              onClick={() => onNavigate('ota')}
              className="text-xs font-medium text-sky-700 hover:underline whitespace-nowrap shrink-0"
            >
              Wgraj OTA
            </button>
          </div>
          <div className="mt-1.5 text-xs text-slate-500">
            Wgranych pakietów: <span className="font-mono tabular-nums">{status.otaHistory.length}</span>
          </div>
        </div>
      </div>

      {/* Real Services Table */}
      <section className="bg-white border border-slate-200 rounded-lg">
        <div className="p-5 border-b border-slate-200">
          <h2 className="text-base font-semibold text-slate-900">
            Usługi Emulowanego Węzła ESPHome
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Rzeczywisty stan gniazd sieciowych, uwierzytelniania i interfejsów uruchomionych w kontenerze.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-5">Usługa</th>
                <th className="py-3 px-4">Adres / Interfejs</th>
                <th className="py-3 px-4">Szczegóły</th>
                <th className="py-3 px-5 text-right">Stan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {serviceRows.map((row) => (
                <tr key={row.name} className="hover:bg-slate-50/60">
                  <td className="py-3 px-5 font-medium text-slate-900">{row.name}</td>
                  <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums">
                    {row.endpoint}
                  </td>
                  <td className="py-3 px-4 text-xs text-slate-600">{row.detail}</td>
                  <td className="py-3 px-5 text-right text-xs font-medium">
                    <span className={row.ok ? 'text-emerald-700' : 'text-amber-700'}>
                      {row.state}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Real Host & Configuration Resolution Table */}
      <section className="bg-white border border-slate-200 rounded-lg">
        <div className="p-5 border-b border-slate-200">
          <h2 className="text-base font-semibold text-slate-900">
            Konfiguracja Węzła i Parametry Hosta Linux
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Priorytet parametrów: zmienne <span className="font-mono">ENV</span> z Docker Compose nadpisują lokalny plik <span className="font-mono">/config/node.yaml</span>.
          </p>
        </div>
        <div className="divide-y divide-slate-100">
          {hostRows.map((row) => (
            <div
              key={row.label}
              className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-sm"
            >
              <span className="text-slate-600">{row.label}</span>
              <div className="flex items-center gap-2 font-mono text-xs tabular-nums">
                <span className="text-slate-900">{row.value}</span>
                <span className="text-slate-400" aria-hidden="true">·</span>
                <span className="text-slate-500">{row.source}</span>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
