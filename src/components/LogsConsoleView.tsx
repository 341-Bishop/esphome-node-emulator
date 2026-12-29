import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Pause, Play, Search, Trash2 } from 'lucide-react';
import type { LogEntry, LogLevel, NodeStatus } from '../types/esphome';

interface LogsConsoleViewProps {
  status: NodeStatus;
  logs: LogEntry[];
  sseConnected: boolean;
  paused: boolean;
  onTogglePause: () => void;
  onClear: () => void;
}

const LEVEL_COLORS: Record<LogLevel, string> = {
  D: 'text-sky-400',
  I: 'text-emerald-400',
  W: 'text-amber-400',
  E: 'text-rose-400',
};

const LEVEL_LABELS: Array<{ id: LogLevel | 'ALL'; label: string }> = [
  { id: 'ALL', label: 'Wszystkie' },
  { id: 'D', label: 'DEBUG' },
  { id: 'I', label: 'INFO' },
  { id: 'W', label: 'WARN' },
  { id: 'E', label: 'ERROR' },
];

export function LogsConsoleView({
  status,
  logs,
  sseConnected,
  paused,
  onTogglePause,
  onClear,
}: LogsConsoleViewProps) {
  const [levelFilter, setLevelFilter] = useState<LogLevel | 'ALL'>('ALL');
  const [search, setSearch] = useState('');
  const endRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((entry) => {
      if (levelFilter !== 'ALL' && entry.level !== levelFilter) return false;
      if (!q) return true;
      return (
        entry.tag.toLowerCase().includes(q) ||
        entry.message.toLowerCase().includes(q)
      );
    });
  }, [logs, levelFilter, search]);

  useEffect(() => {
    if (!paused) {
      endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [filtered.length, paused]);

  const handleDownloadLogs = () => {
    const text = filtered
      .map((l) => `[${l.ts}][${l.level}][${l.tag}] ${l.message}`)
      .join('\n');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${status.nodeName}.log`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Logi Węzła (SSE <span className="font-mono text-xl">/events</span>)
          </h1>
          <p className="text-sm text-slate-600">
            Rzeczywisty strumień zdarzeń z serwera Native API, BlueZ Bluetooth Proxy oraz OTA.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onTogglePause}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
            <span>{paused ? 'Wznów' : 'Wstrzymaj'}</span>
          </button>
          <button
            type="button"
            onClick={handleDownloadLogs}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Pobierz .log</span>
          </button>
          <button
            type="button"
            onClick={onClear}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Wyczyść</span>
          </button>
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
          {LEVEL_LABELS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setLevelFilter(item.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                levelFilter === item.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-3">
          <div className="relative flex-1 sm:w-64">
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filtruj komponent lub treść..."
              aria-label="Szukaj w logach"
              className="w-full pl-9 pr-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-sky-600"
            />
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap shrink-0">
            {filtered.length} wpisów
          </span>
        </div>
      </div>

      <div className="bg-[#0B1120] border border-slate-800 rounded-lg overflow-hidden">
        <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between text-xs font-mono text-slate-400">
          <span>
            {status.nodeName} · {sseConnected ? 'Strumień SSE aktywny' : 'Oczekiwanie na SSE'}
            {paused ? ' (wstrzymany)' : ''}
          </span>
          <span>TZ: {status.timezone}</span>
        </div>
        <div className="p-4 h-[480px] overflow-y-auto font-mono text-[12.5px] leading-6 text-slate-200 space-y-0.5">
          {filtered.length === 0 ? (
            <div className="py-12 text-center text-slate-500">
              Brak wpisów spełniających kryteria filtra.
            </div>
          ) : (
            filtered.map((entry) => (
              <div key={entry.id} className="flex gap-2 break-all">
                <span className="text-slate-500 shrink-0 tabular-nums">[{entry.ts}]</span>
                <span className={`font-semibold shrink-0 ${LEVEL_COLORS[entry.level]}`}>
                  [{entry.level}]
                </span>
                <span className="text-slate-400 shrink-0">[{entry.tag}]</span>
                <span className="text-slate-100">{entry.message}</span>
              </div>
            ))
          )}
          <div ref={endRef} />
        </div>
      </div>
    </div>
  );
}
