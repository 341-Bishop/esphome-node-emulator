import { useCallback, useEffect, useRef, useState } from 'react';
import type { AuthState, BleDevice, LogEntry, NodeStatus } from '../types/esphome';

export function useLiveNode() {
  const [auth, setAuth] = useState<AuthState>({
    authEnabled: false,
    authenticated: true,
    username: null,
  });
  const [authChecked, setAuthChecked] = useState(false);
  const [token, setToken] = useState<string>('');
  const tokenRef = useRef<string>('');

  const [status, setStatus] = useState<NodeStatus | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [yamlContent, setYamlContent] = useState('');
  const [yamlPath, setYamlPath] = useState('/config/node.yaml');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sseConnected, setSseConnected] = useState(false);
  const [logsPaused, setLogsPaused] = useState(false);
  const logsPausedRef = useRef(false);

  useEffect(() => {
    logsPausedRef.current = logsPaused;
  }, [logsPaused]);

  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  const authHeaders = useCallback(
    (extra?: Record<string, string>): Record<string, string> => {
      const headers: Record<string, string> = { ...(extra || {}) };
      if (tokenRef.current) {
        headers.Authorization = `Bearer ${tokenRef.current}`;
      }
      return headers;
    },
    []
  );

  // 1. Check optional auth status on boot
  useEffect(() => {
    let active = true;
    fetch('/api/auth/status')
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((data: AuthState) => {
        if (!active) return;
        setAuth(data);
        setAuthChecked(true);
        if (data.authEnabled && !data.authenticated) {
          setLoading(false);
        }
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Brak połączenia z węzłem');
        setAuthChecked(true);
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const fetchAll = useCallback(async () => {
    try {
      const headers = authHeaders();
      const [stRes, lgRes, ymRes] = await Promise.all([
        fetch('/api/status', { headers }),
        fetch('/api/logs', { headers }),
        fetch('/api/config/yaml', { headers }),
      ]);
      if (stRes.status === 401) {
        setAuth((prev) => ({ ...prev, authEnabled: true, authenticated: false, username: null }));
        setToken('');
        setLoading(false);
        return;
      }
      if (!stRes.ok) throw new Error(`HTTP ${stRes.status}`);
      const stData: NodeStatus = await stRes.json();
      setStatus(stData);
      if (lgRes.ok) {
        const lgData = await lgRes.json();
        setLogs(Array.isArray(lgData.logs) ? lgData.logs : []);
      }
      if (ymRes.ok) {
        const ymData = await ymRes.json();
        setYamlPath(ymData.path || '/config/node.yaml');
        setYamlContent(ymData.content || '');
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Brak połączenia z węzłem ESPHome');
    } finally {
      setLoading(false);
    }
  }, [authHeaders]);

  // 2. Connect polling & header-authenticated SSE stream once authenticated
  useEffect(() => {
    if (!authChecked || (auth.authEnabled && !auth.authenticated)) {
      return;
    }

    setLoading(true);
    fetchAll();

    const poll = window.setInterval(async () => {
      try {
        const res = await fetch('/api/status', { headers: authHeaders() });
        if (res.status === 401) {
          setAuth((prev) => ({ ...prev, authenticated: false, username: null }));
          setToken('');
          return;
        }
        if (res.ok) {
          const data: NodeStatus = await res.json();
          setStatus(data);
        }
      } catch {
        // transient hiccup
      }
    }, 5000);

    // Fetch-based SSE stream so Bearer auth stays strictly in headers (never in URLs)
    const abortController = new AbortController();

    const handleSseMessage = (eventName: string, rawData: string) => {
      try {
        if (eventName === 'status') {
          const parsed: NodeStatus = JSON.parse(rawData);
          setStatus(parsed);
        } else if (eventName === 'log') {
          if (logsPausedRef.current) return;
          const entry: LogEntry = JSON.parse(rawData);
          setLogs((prev) => [...prev.slice(-299), entry]);
        } else if (eventName === 'ble') {
          const devices: BleDevice[] = JSON.parse(rawData);
          setStatus((prev) =>
            prev
              ? {
                  ...prev,
                  bluetooth: {
                    ...prev.bluetooth,
                    devices,
                    activeGattSlots: devices.filter((d) => d.connected).length,
                  },
                }
              : prev
          );
        }
      } catch {
        // ignore malformed chunk
      }
    };

    const connectSse = async () => {
      try {
        const res = await fetch('/events', {
          headers: authHeaders({ Accept: 'text/event-stream' }),
          signal: abortController.signal,
        });
        if (!res.ok || !res.body) {
          setSseConnected(false);
          return;
        }
        setSseConnected(true);
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const frames = buffer.split('\n\n');
          buffer = frames.pop() ?? '';
          for (const frame of frames) {
            let evName = 'message';
            const dataLines: string[] = [];
            for (const line of frame.split('\n')) {
              if (line.startsWith('event:')) evName = line.slice(6).trim();
              else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
            }
            if (dataLines.length > 0) {
              handleSseMessage(evName, dataLines.join('\n'));
            }
          }
        }
      } catch {
        if (!abortController.signal.aborted) {
          setSseConnected(false);
        }
      }
    };

    connectSse();

    return () => {
      window.clearInterval(poll);
      abortController.abort();
      setSseConnected(false);
    };
  }, [authChecked, auth.authEnabled, auth.authenticated, token, authHeaders, fetchAll]);

  const login = useCallback(
    async (username: string, password: string): Promise<{ ok: boolean; error?: string }> => {
      try {
        const res = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          return { ok: false, error: data.error || 'Błąd logowania.' };
        }
        tokenRef.current = data.token || '';
        setToken(data.token || '');
        setAuth((prev) => ({
          ...prev,
          authenticated: true,
          username: data.username || username,
        }));
        return { ok: true };
      } catch {
        return { ok: false, error: 'Brak połączenia z serwerem.' };
      }
    },
    []
  );

  const logout = useCallback(async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST', headers: authHeaders() });
    } catch {
      // ignore
    }
    tokenRef.current = '';
    setToken('');
    setStatus(null);
    setLogs([]);
    setAuth((prev) => ({ ...prev, authenticated: false, username: null }));
  }, [authHeaders]);

  const restartNode = useCallback(async () => {
    await fetch('/api/node/restart', { method: 'POST', headers: authHeaders() });
    await fetchAll();
  }, [authHeaders, fetchAll]);

  const toggleBleScan = useCallback(
    async (active: boolean) => {
      await fetch('/api/ble/scan', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ active }),
      });
    },
    [authHeaders]
  );

  const rescanBle = useCallback(async () => {
    await fetch('/api/ble/rescan', { method: 'POST', headers: authHeaders() });
  }, [authHeaders]);

  const toggleGatt = useCallback(
    async (address: string, connect: boolean) => {
      await fetch('/api/ble/gatt', {
        method: 'POST',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ address, connect }),
      });
    },
    [authHeaders]
  );

  const uploadOta = useCallback(
    async (
      body: ArrayBuffer | string,
      filename: string,
      password: string
    ): Promise<{ ok: boolean; error?: string }> => {
      const headers = authHeaders({
        'X-OTA-Filename': filename,
        'Content-Type':
          typeof body === 'string'
            ? 'text/yaml; charset=utf-8'
            : 'application/octet-stream',
      });
      if (password.trim()) {
        headers['X-OTA-Password'] = password.trim();
      }
      const res = await fetch('/update', {
        method: 'POST',
        headers,
        body,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        return { ok: false, error: json.error || `Błąd OTA (HTTP ${res.status})` };
      }
      if (json.status) setStatus(json.status);
      if (filename.toLowerCase().endsWith('.yaml') || filename.toLowerCase().endsWith('.yml')) {
        const ymRes = await fetch('/api/config/yaml', { headers: authHeaders() });
        if (ymRes.ok) {
          const ym = await ymRes.json();
          setYamlContent(ym.content || '');
        }
      }
      return { ok: true };
    },
    [authHeaders]
  );

  const clearLogs = useCallback(() => setLogs([]), []);

  return {
    auth,
    authChecked,
    login,
    logout,
    status,
    logs,
    yamlContent,
    setYamlContent,
    yamlPath,
    loading,
    error,
    sseConnected,
    logsPaused,
    setLogsPaused,
    clearLogs,
    restartNode,
    toggleBleScan,
    rescanBle,
    toggleGatt,
    uploadOta,
  };
}
