import { Activity, Bluetooth, LogOut, Terminal, UploadCloud, X } from 'lucide-react';
import type { AuthState, NavSection, NodeStatus } from '../types/esphome';

interface SidebarProps {
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  status: NodeStatus | null;
  auth: AuthState;
  onLogout: () => void;
  sseConnected: boolean;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  Icon: typeof Activity;
}> = [
  { id: 'status', label: 'Status i Węzeł', Icon: Activity },
  { id: 'bluetooth', label: 'Bluetooth Proxy', Icon: Bluetooth },
  { id: 'logs', label: 'Logi (SSE)', Icon: Terminal },
  { id: 'ota', label: 'Aktualizacja OTA', Icon: UploadCloud },
];

function formatUptime(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function Sidebar({
  activeSection,
  onSelectSection,
  status,
  auth,
  onLogout,
  sseConnected,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const navContent = (
    <div className="flex h-full flex-col bg-white border-r border-slate-200">
      <div className="flex h-16 items-center justify-between px-5 border-b border-slate-200">
        <span className="text-[15px] font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
          ESPHome Node
        </span>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Zamknij menu"
          className="lg:hidden p-2 -mr-2 text-slate-500 hover:text-slate-900 rounded-md focus-visible:outline-2 focus-visible:outline-sky-600"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-5 space-y-1" aria-label="Nawigacja węzła">
        {NAV_ITEMS.map(({ id, label, Icon }) => {
          const active = activeSection === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => {
                onSelectSection(id);
                onCloseMobile();
              }}
              className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-sky-600 ${
                active
                  ? 'bg-sky-50 text-sky-700'
                  : 'text-slate-700 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-sky-600' : 'text-slate-400'}`} />
              <span className="truncate">{label}</span>
            </button>
          );
        })}
      </nav>

      {status && status.peers && status.peers.length > 0 && (
        <div className="border-t border-slate-200 px-3 py-3">
          <div className="px-2 pb-1.5 text-[11px] font-medium uppercase tracking-wide text-slate-400">
            Inne węzły
          </div>
          <ul className="space-y-0.5">
            {status.peers.map((peer) => (
              <li key={peer.name}>
                <a
                  href={`http://${peer.ip}:${peer.webPort}/`}
                  target="_blank"
                  rel="noreferrer"
                  title={`Otwórz panel ${peer.friendly || peer.name} (${peer.ip}:${peer.webPort})`}
                  className="flex items-center justify-between gap-2 px-2 py-1.5 text-sm rounded-lg text-slate-700 hover:bg-slate-50 hover:text-slate-900"
                >
                  <span className="truncate">{peer.friendly || peer.name}</span>
                  <span className="font-mono text-[11px] text-slate-400 shrink-0 tabular-nums">
                    {peer.ip}:{peer.webPort}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="border-t border-slate-200 px-5 py-4 text-xs text-slate-600 space-y-1.5">
        <div className="font-medium text-slate-900 truncate">
          {status?.friendlyName || 'ESPHome Bluetooth Proxy'}
        </div>
        <div className="font-mono tabular-nums text-slate-500">
          {status ? `${status.nodeIp} · ${status.bluetooth.hciDevice}` : 'Łączenie...'}
        </div>
        <div className="flex items-center justify-between pt-1 text-slate-500">
          <span>{sseConnected ? 'SSE: Połączony' : 'SSE: Rozłączony'}</span>
          <span className="font-mono tabular-nums">
            {status ? formatUptime(status.uptimeSeconds) : '--:--:--'}
          </span>
        </div>

        {auth.authEnabled && auth.authenticated && (
          <div className="pt-2 mt-2 border-t border-slate-100 flex items-center justify-between">
            <span className="font-mono text-slate-500 truncate">{auth.username}</span>
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-900 whitespace-nowrap shrink-0"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Wyloguj</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block w-64 shrink-0 h-screen sticky top-0">
        {navContent}
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative w-72 max-w-[85vw] h-full z-10">
            {navContent}
          </aside>
        </div>
      )}
    </>
  );
}
