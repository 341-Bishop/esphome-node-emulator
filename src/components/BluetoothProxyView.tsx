import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Check, Copy, RefreshCw, Search } from 'lucide-react';
import type { BleDevice, NodeStatus } from '../types/esphome';

type SortKey = 'name' | 'address' | 'manufacturerId' | 'rssi' | 'packets' | 'connected';
type SortDir = 'asc' | 'desc';

const TEXT_KEYS: SortKey[] = ['name', 'address', 'manufacturerId'];

interface BluetoothProxyViewProps {
  status: NodeStatus;
  onToggleScan: (active: boolean) => Promise<void>;
  onRescan: () => Promise<void>;
  onToggleGatt: (address: string, connect: boolean) => Promise<void>;
}

function rssiQualityLabel(rssi: number): { label: string; colorClass: string } {
  if (rssi >= -60) return { label: 'Silny', colorClass: 'text-emerald-700' };
  if (rssi >= -75) return { label: 'Średni', colorClass: 'text-amber-700' };
  return { label: 'Słaby', colorClass: 'text-red-700' };
}

export function BluetoothProxyView({
  status,
  onToggleScan,
  onRescan,
  onToggleGatt,
}: BluetoothProxyViewProps) {
  const [query, setQuery] = useState('');
  const [onlyConnected, setOnlyConnected] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  // Sortowanie dopiero po kliknięciu nagłówka — bez automatycznego przestawiania wierszy,
  // gdy zmienia się RSSI / licznik pakietów (wiersze wcześniej „skakały" przy każdym zdarzeniu SSE).
  const [sortKey, setSortKey] = useState<SortKey>('name');
  const [sortDir, setSortDir] = useState<SortDir>('asc');

  const toggleSort = (key: SortKey) => {
    if (key === sortKey) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      // tekstowe rosnąco, liczbowe/flagowe malejąco (najsilniejsze RSSI / najwięcej pakietów na górze)
      setSortDir(TEXT_KEYS.includes(key) ? 'asc' : 'desc');
    }
  };

  const bt = status.bluetooth;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows: BleDevice[] = bt.devices.filter((d) => {
      if (onlyConnected && !d.connected) return false;
      if (!q) return true;
      return (
        d.name.toLowerCase().includes(q) ||
        d.address.toLowerCase().includes(q) ||
        d.manufacturerId.toLowerCase().includes(q)
      );
    });
    const dir = sortDir === 'asc' ? 1 : -1;
    rows.sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'rssi') cmp = a.rssi - b.rssi;
      else if (sortKey === 'packets') cmp = a.packets - b.packets;
      else if (sortKey === 'connected') cmp = Number(a.connected) - Number(b.connected);
      else cmp = a[sortKey].localeCompare(b[sortKey], 'pl', { sensitivity: 'base' });
      if (cmp === 0) cmp = a.address.localeCompare(b.address);
      return cmp * dir;
    });
    return rows;
  }, [bt.devices, query, onlyConnected, sortKey, sortDir]);

  const SortHeader = ({
    label,
    sortField,
    align = 'left',
  }: {
    label: string;
    sortField: SortKey;
    align?: 'left' | 'right';
  }) => {
    const active = sortKey === sortField;
    const Icon = !active ? ArrowUpDown : sortDir === 'asc' ? ArrowUp : ArrowDown;
    return (
      <th
        className={`py-3 ${align === 'right' ? 'px-4 text-right' : 'px-5 text-left'}`}
        aria-sort={active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}
      >
        <button
          type="button"
          onClick={() => toggleSort(sortField)}
          className={`inline-flex items-center gap-1 text-xs font-medium whitespace-nowrap hover:text-slate-900 ${
            active ? 'text-slate-900' : 'text-slate-500'
          } ${align === 'right' ? 'flex-row-reverse' : ''}`}
          title={`Sortuj po: ${label}`}
        >
          <span>{label}</span>
          <Icon className={`h-3.5 w-3.5 ${active ? 'text-sky-600' : 'text-slate-400'}`} />
        </button>
      </th>
    );
  };

  const handleCopy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Bluetooth Proxy v2 i Adaptery HCI
          </h1>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 font-mono tabular-nums">
            <span>Aktywny interfejs: {bt.hciDevice}</span>
            <span aria-hidden="true">·</span>
            <span>MAC: {bt.adapterMac || '—'}</span>
            <span aria-hidden="true">·</span>
            <span>Odebrane ramki: {bt.packetsTotal}</span>
            <span aria-hidden="true">·</span>
            <span>Sloty GATT: {bt.activeGattSlots}/{bt.maxGattSlots}</span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={!bt.hardwareDetected}
            onClick={() => onToggleScan(!bt.scanActive)}
            className={`px-3.5 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
              bt.scanActive
                ? 'bg-sky-600 text-white border-sky-600 hover:bg-sky-700'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
            }`}
          >
            {bt.scanActive ? 'Wstrzymaj skanowanie' : 'Wznów skanowanie'}
          </button>
          <button
            type="button"
            onClick={() => onRescan()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Odśwież adaptery</span>
          </button>
        </div>
      </div>

      {/* Detected Host Bluetooth Dongles Table */}
      <section className="bg-white border border-slate-200 rounded-lg">
        <div className="p-5 border-b border-slate-200">
          <h2 className="text-base font-semibold text-slate-900">
            Wykryte Dongle Bluetooth na Hoście (<span className="font-mono text-sm">/sys/class/bluetooth</span>)
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Konfiguracja adaptera jest po adresie MAC: skopiuj go i ustaw jako <span className="font-mono">BT_ADAPTER_MAC</span> w <span className="font-mono">docker-compose.yml</span>. Interfejs <span className="font-mono">hciN</span> jest tylko informacyjny (może się zmienić po restarcie hosta), a <span className="font-mono">BT_HCI_DEVICE</span> działa jako fallback, gdy MAC nie jest podany.
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-5">Interfejs</th>
                <th className="py-3 px-4">Adres MAC</th>
                <th className="py-3 px-4">Magistrala / Sterownik</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-5 text-right">Kopiuj do konfiguracji</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {bt.availableAdapters.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 px-5 text-center space-y-1.5">
                    <div className="text-sm font-medium text-slate-800">
                      Nie wykryto fizycznych adapterów Bluetooth w /sys/class/bluetooth
                    </div>
                    <p className="text-xs text-slate-500 max-w-xl mx-auto">
                      Upewnij się, że w <span className="font-mono">docker-compose.yml</span> zamontowano wolumeny{' '}
                      <span className="font-mono">/var/run/dbus:/var/run/dbus:ro</span> oraz{' '}
                      <span className="font-mono">/sys/class/bluetooth:/sys/class/bluetooth:ro</span> i że dongle USB jest widoczny w systemie hosta (<span className="font-mono">hciconfig -a</span>).
                    </p>
                  </td>
                </tr>
              ) : (
                bt.availableAdapters.map((adapter) => {
                  const isBound = adapter.hci === bt.hciDevice;
                  const macKey = `mac-${adapter.hci}`;
                  const envKey = `env-${adapter.hci}`;
                  return (
                    <tr key={adapter.hci} className="hover:bg-slate-50/70">
                      <td className="py-3 px-5 font-mono text-xs font-semibold text-slate-900">
                        {adapter.hci}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-800 tabular-nums">
                        {adapter.mac || 'Nieznany'}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600">
                        <span>{adapter.bus}</span>
                        {adapter.driver ? ` · ${adapter.driver}` : ''}
                        {adapter.product ? ` · ${adapter.product}` : ''}
                      </td>
                      <td className="py-3 px-4 text-xs font-medium">
                        <span className={isBound ? 'text-emerald-700' : 'text-slate-500'}>
                          {isBound ? 'Aktywny w Proxy' : 'Dostępny'}
                        </span>
                      </td>
                      <td className="py-3 px-5 text-right">
                        <div className="inline-flex items-center gap-2">
                          {adapter.mac && (
                            <button
                              type="button"
                              onClick={() => handleCopy(macKey, adapter.mac)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
                            >
                              {copiedKey === macKey ? (
                                <Check className="h-3.5 w-3.5 text-emerald-600" />
                              ) : (
                                <Copy className="h-3.5 w-3.5 text-slate-400" />
                              )}
                              <span>Kopiuj MAC</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              handleCopy(
                                envKey,
                                adapter.mac
                                  ? `BT_ADAPTER_MAC=${adapter.mac}`
                                  : `BT_HCI_DEVICE=${adapter.hci}`
                              )
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-sky-700 bg-sky-50 hover:bg-sky-100 rounded-md whitespace-nowrap shrink-0"
                          >
                            {copiedKey === envKey ? (
                              <Check className="h-3.5 w-3.5 text-emerald-600" />
                            ) : (
                              <Copy className="h-3.5 w-3.5" />
                            )}
                            <span>Kopiuj ENV</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* GATT Slots */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-slate-500">
            Sloty Aktywnych Połączeń GATT (BLE_ACTIVE_CONNECTIONS)
          </span>
          <span className="text-xs font-mono tabular-nums text-slate-700">
            {bt.activeGattSlots} / {bt.maxGattSlots}
          </span>
        </div>
        <div className="mt-3 grid grid-cols-5 sm:grid-cols-10 gap-2">
          {Array.from({ length: bt.maxGattSlots }, (_, idx) => {
            const occupied = idx < bt.activeGattSlots;
            return (
              <div
                key={idx}
                className={`h-8 rounded-md border flex items-center justify-center font-mono text-xs tabular-nums ${
                  occupied
                    ? 'bg-sky-50 border-sky-300 text-sky-800 font-medium'
                    : 'bg-slate-50 border-slate-200 text-slate-400'
                }`}
              >
                S{idx + 1}
              </div>
            );
          })}
        </div>
      </div>

      {/* Real BLE Devices Table */}
      <section className="bg-white border border-slate-200 rounded-lg">
        <div className="p-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Wykryte Urządzenia BLE ({filtered.length})
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Domyślnie posortowane po nazwie; kolejność zmienisz, klikając nagłówek kolumny.
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setOnlyConnected(false)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  !onlyConnected ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Wszystkie
              </button>
              <button
                type="button"
                onClick={() => setOnlyConnected(true)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  onlyConnected ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Aktywne GATT
              </button>
            </div>

            <div className="relative min-w-[210px]">
              <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filtruj nazwę lub MAC..."
                aria-label="Filtruj urządzenia BLE"
                className="w-full pl-9 pr-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-sky-600"
              />
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70">
                <SortHeader label="Urządzenie" sortField="name" />
                <SortHeader label="Adres MAC" sortField="address" />
                <SortHeader label="Producent / UUID" sortField="manufacturerId" />
                <SortHeader label="RSSI" sortField="rssi" align="right" />
                <SortHeader label="Pakiety" sortField="packets" align="right" />
                <SortHeader label="GATT" sortField="connected" align="right" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 px-5 text-center text-xs text-slate-500">
                    {bt.hardwareDetected
                      ? `Oczekiwanie na reklamy BLE z interfejsu ${bt.hciDevice}...`
                      : 'Brak danych BLE — podłącz fizyczny adapter Bluetooth do kontenera.'}
                  </td>
                </tr>
              ) : (
                filtered.map((dev) => {
                  const quality = rssiQualityLabel(dev.rssi);
                  return (
                    <tr key={dev.address} className="hover:bg-slate-50/70">
                      <td className="py-3 px-5 font-medium text-slate-900">{dev.name}</td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-700 tabular-nums">
                        {dev.address}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-500">
                        {dev.manufacturerId || '—'}
                        {dev.serviceUuids[0] ? ` · ${dev.serviceUuids[0].slice(0, 8)}` : ''}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-xs">
                        <div className="font-medium text-slate-900">{dev.rssi} dBm</div>
                        <div className={quality.colorClass}>{quality.label}</div>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-slate-600">
                        {dev.packets}
                      </td>
                      <td className="py-3 px-5 text-right">
                        <button
                          type="button"
                          onClick={() => onToggleGatt(dev.address, !dev.connected)}
                          title="Ręczny test GATT (diagnostyka). Home Assistant łączy się przez protokół Native API."
                          className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 ${
                            dev.connected
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          {dev.connected ? 'Rozłącz GATT' : 'Połącz GATT'}
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
