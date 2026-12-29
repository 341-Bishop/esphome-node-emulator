import { useState } from 'react';
import { Menu, RefreshCw } from 'lucide-react';
import { BluetoothProxyView } from './components/BluetoothProxyView';
import { LoginView } from './components/LoginView';
import { LogsConsoleView } from './components/LogsConsoleView';
import { NodePanelView } from './components/NodePanelView';
import { OtaUpdateView } from './components/OtaUpdateView';
import { Sidebar } from './components/Sidebar';
import { useLiveNode } from './hooks/useLiveNode';
import type { NavSection } from './types/esphome';

const SECTION_TITLES: Record<NavSection, string> = {
  status: 'Status i Węzeł',
  bluetooth: 'Bluetooth Proxy',
  logs: 'Logi (SSE)',
  ota: 'Aktualizacja OTA',
};

export default function App() {
  const [activeSection, setActiveSection] = useState<NavSection>('status');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [restarting, setRestarting] = useState(false);

  const node = useLiveNode();

  const handleRestart = async () => {
    setRestarting(true);
    try {
      await node.restartNode();
    } finally {
      setRestarting(false);
    }
  };

  if (!node.authChecked) {
    return (
      <div className="min-h-screen bg-[#F6F8FA] flex items-center justify-center text-sm text-slate-500">
        Łączenie z węzłem ESPHome...
      </div>
    );
  }

  if (node.auth.authEnabled && !node.auth.authenticated) {
    return <LoginView nodeName={node.auth.nodeName} onLogin={node.login} />;
  }

  return (
    <div className="min-h-screen flex bg-[#F6F8FA] text-[#0F172A]">
      <Sidebar
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        status={node.status}
        auth={node.auth}
        onLogout={node.logout}
        sseConnected={node.sseConnected}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-16 bg-white border-b border-slate-200 sticky top-0 z-30 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Otwórz nawigację"
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900 rounded-md focus-visible:outline-2 focus-visible:outline-sky-600"
            >
              <Menu className="h-5 w-5" />
            </button>

            <nav
              aria-label="Ścieżka nawigacji"
              className="flex items-center gap-2 text-sm min-w-0 truncate"
            >
              <span className="font-mono text-xs sm:text-sm text-slate-500 truncate">
                {node.status?.nodeName || 'esphome-bt-proxy'}
              </span>
              <span className="text-slate-300" aria-hidden="true">
                /
              </span>
              <span className="font-semibold text-slate-900 whitespace-nowrap shrink-0">
                {SECTION_TITLES[activeSection]}
              </span>
            </nav>
          </div>

          <button
            type="button"
            disabled={restarting || !node.status}
            onClick={handleRestart}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-sky-600 rounded-lg hover:bg-sky-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${restarting ? 'animate-spin' : ''}`} />
            <span>{restarting ? 'Restartowanie...' : 'Restart węzła'}</span>
          </button>
        </header>

        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-7 max-w-[1200px] w-full mx-auto">
          {node.loading ? (
            <div className="bg-white border border-slate-200 rounded-lg p-8 text-sm text-slate-500">
              Łączenie z węzłem ESPHome...
            </div>
          ) : node.error || !node.status ? (
            <div className="bg-white border border-red-200 rounded-lg p-8 space-y-2">
              <div className="text-sm font-semibold text-red-800">
                Nie udało się pobrać statusu węzła
              </div>
              <p className="text-xs text-slate-600">{node.error}</p>
            </div>
          ) : (
            <>
              {activeSection === 'status' && (
                <NodePanelView status={node.status} onNavigate={setActiveSection} />
              )}

              {activeSection === 'bluetooth' && (
                <BluetoothProxyView
                  status={node.status}
                  onToggleScan={node.toggleBleScan}
                  onRescan={node.rescanBle}
                  onToggleGatt={node.toggleGatt}
                />
              )}

              {activeSection === 'logs' && (
                <LogsConsoleView
                  status={node.status}
                  logs={node.logs}
                  sseConnected={node.sseConnected}
                  paused={node.logsPaused}
                  onTogglePause={() => node.setLogsPaused((p) => !p)}
                  onClear={node.clearLogs}
                />
              )}

              {activeSection === 'ota' && (
                <OtaUpdateView
                  status={node.status}
                  yamlContent={node.yamlContent}
                  yamlPath={node.yamlPath}
                  onChangeYaml={node.setYamlContent}
                  onUploadOta={node.uploadOta}
                />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}
