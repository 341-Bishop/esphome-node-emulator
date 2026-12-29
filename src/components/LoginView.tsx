import { useState } from 'react';
import { Lock } from 'lucide-react';

interface LoginViewProps {
  nodeName?: string;
  onLogin: (username: string, password: string) => Promise<{ ok: boolean; error?: string }>;
}

export function LoginView({ nodeName, onLogin }: LoginViewProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await onLogin(username, password);
      if (!res.ok) {
        setError(res.error || 'Nieprawidłowy login lub hasło.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F6F8FA] flex items-center justify-center p-4">
      <div className="w-full max-w-sm bg-white border border-slate-200 rounded-lg p-6 space-y-6">
        <div className="space-y-1.5">
          <div className="inline-flex items-center gap-2 text-slate-900">
            <Lock className="h-4 w-4 text-sky-600" />
            <h1 className="text-lg font-bold tracking-tight">ESPHome Node</h1>
          </div>
          <p className="text-xs text-slate-500">
            Panel systemowy węzła{' '}
            <span className="font-mono text-slate-700">{nodeName || 'esphome-bt-proxy'}</span>{' '}
            wymaga logowania (skonfigurowano <span className="font-mono">WEB_AUTH_USER</span>).
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label
              htmlFor="login-username"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Login
            </label>
            <input
              id="login-username"
              type="text"
              required
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-sky-600"
            />
          </div>

          <div>
            <label
              htmlFor="login-password"
              className="block text-xs font-medium text-slate-700 mb-1.5"
            >
              Hasło
            </label>
            <input
              id="login-password"
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-sky-600"
            />
          </div>

          {error && (
            <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full px-4 py-2.5 text-sm font-medium text-white bg-sky-600 rounded-lg hover:bg-sky-700 disabled:opacity-50 transition-colors"
          >
            {submitting ? 'Logowanie...' : 'Zaloguj się'}
          </button>
        </form>
      </div>
    </div>
  );
}
