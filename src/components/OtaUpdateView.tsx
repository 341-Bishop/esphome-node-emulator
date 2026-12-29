import { useRef, useState } from 'react';
import { Check, Copy, UploadCloud } from 'lucide-react';
import type { NodeStatus } from '../types/esphome';

interface OtaUpdateViewProps {
  status: NodeStatus;
  yamlContent: string;
  yamlPath: string;
  onChangeYaml: (value: string) => void;
  onUploadOta: (
    body: ArrayBuffer | string,
    filename: string,
    password: string
  ) => Promise<{ ok: boolean; error?: string }>;
}

export function OtaUpdateView({
  status,
  yamlContent,
  yamlPath,
  onChangeYaml,
  onUploadOta,
}: OtaUpdateViewProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [otaPassword, setOtaPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [copiedCmd, setCopiedCmd] = useState(false);

  const cliCommand = `esphome upload config/node.yaml --device ${status.nodeIp}`;

  const handleUploadFile = async () => {
    if (!selectedFile) return;
    setBusy(true);
    setFeedback(null);
    try {
      const isYaml =
        selectedFile.name.toLowerCase().endsWith('.yaml') ||
        selectedFile.name.toLowerCase().endsWith('.yml');
      const payload = isYaml ? await selectedFile.text() : await selectedFile.arrayBuffer();
      const result = await onUploadOta(payload, selectedFile.name, otaPassword);
      if (result.ok) {
        setFeedback({ type: 'ok', text: `Zastosowano aktualizację OTA z pliku ${selectedFile.name}.` });
        setSelectedFile(null);
        if (fileInputRef.current) fileInputRef.current.value = '';
      } else {
        setFeedback({ type: 'err', text: result.error || 'Nie udało się wgrać pliku OTA.' });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSaveYamlOta = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const result = await onUploadOta(yamlContent, 'node.yaml', otaPassword);
      if (result.ok) {
        setFeedback({ type: 'ok', text: 'Zapisano node.yaml i przeładowano konfigurację węzła.' });
      } else {
        setFeedback({ type: 'err', text: result.error || 'Błąd zapisu YAML przez OTA.' });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCopyCli = async () => {
    try {
      await navigator.clipboard.writeText(cliCommand);
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-8">
      <div className="space-y-1.5">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Aktualizacja OTA (Web <span className="font-mono text-xl">/update</span> & Port {status.ports.ota})
        </h1>
        <p className="text-sm text-slate-600">
          Zapisuje przesłany plik konfiguracji <span className="font-mono text-slate-800">node.yaml</span> lub paczkę firmware bezpośrednio na dysk kontenera i przeładowuje ustawienia węzła.
        </p>
      </div>

      {feedback && (
        <div
          className={`rounded-lg border px-4 py-3 text-sm ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {feedback.text}
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
        <div className="xl:col-span-5 flex flex-col gap-6">
          <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Web OTA (<span className="font-mono text-sm">POST /update</span>)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Obsługuje pliki <span className="font-mono">.yaml</span>, <span className="font-mono">.yml</span>, <span className="font-mono">.bin</span> oraz <span className="font-mono">.tar.gz</span>.
              </p>
            </div>

            {status.services.otaPasswordProtected && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Hasło OTA (OTA_PASSWORD)
                </label>
                <input
                  type="password"
                  value={otaPassword}
                  onChange={(e) => setOtaPassword(e.target.value)}
                  placeholder="Wprowadź hasło OTA..."
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:border-sky-600"
                />
              </div>
            )}

            <div className="border border-dashed border-slate-300 rounded-lg p-5 bg-slate-50/70 text-center space-y-3">
              <UploadCloud className="h-7 w-7 text-slate-400 mx-auto" />
              <div className="text-sm text-slate-700">
                {selectedFile ? (
                  <span className="font-mono text-slate-900">
                    {selectedFile.name} ({selectedFile.size} B)
                  </span>
                ) : (
                  'Wybierz plik YAML lub firmware do wgrania'
                )}
              </div>
              <div className="flex items-center justify-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".yaml,.yml,.bin,.gz,.tar"
                  onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
                  className="hidden"
                  id="real-ota-file-input"
                />
                <label
                  htmlFor="real-ota-file-input"
                  className="cursor-pointer px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                >
                  Wybierz plik
                </label>
                <button
                  type="button"
                  disabled={!selectedFile || busy}
                  onClick={handleUploadFile}
                  className="px-4 py-2 text-xs font-medium text-white bg-sky-600 rounded-lg hover:bg-sky-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  {busy ? 'Wgrywanie...' : 'Wgraj przez OTA'}
                </button>
              </div>
            </div>
          </section>

          <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3 flex-1">
            <h2 className="text-base font-semibold text-slate-900">
              ESPHome Native OTA (TCP {status.ports.ota})
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              Port TCP <span className="font-mono text-slate-800">{status.ports.ota}</span> jest{' '}
              <span className="font-medium text-slate-900">
                {status.services.otaListening ? 'aktywny' : 'nieaktywny'}
              </span>
              . Możesz wysyłać aktualizacje z ESPHome CLI lub Dashboard:
            </p>
            <div className="bg-[#0B1120] rounded-lg p-3.5 flex items-center justify-between gap-2">
              <code className="text-xs text-slate-100 font-mono truncate">{cliCommand}</code>
              <button
                type="button"
                onClick={handleCopyCli}
                aria-label="Kopiuj polecenie OTA"
                className="p-1.5 text-slate-400 hover:text-white rounded transition-colors shrink-0"
              >
                {copiedCmd ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
              </button>
            </div>
          </section>
        </div>

        <section className="xl:col-span-7 bg-white border border-slate-200 rounded-lg flex flex-col">
          <div className="p-5 border-b border-slate-200">
            <h2 className="text-base font-semibold text-slate-900">
              Konfiguracja węzła (<span className="font-mono text-sm">{yamlPath}</span>)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Rzeczywista zawartość pliku YAML zamontowanego w wolumenie <span className="font-mono">/config</span>.
            </p>
          </div>
          <div className="p-4 flex-1 flex flex-col gap-4">
            <textarea
              value={yamlContent}
              onChange={(e) => onChangeYaml(e.target.value)}
              spellCheck={false}
              aria-label="Edytor pliku node.yaml"
              className="w-full flex-1 min-h-[280px] p-4 font-mono text-xs leading-5 bg-[#0B1120] text-slate-100 rounded-lg border border-slate-800 focus:outline-none focus:border-sky-500 resize-y"
            />
            <div className="flex items-center justify-between gap-4">
              <span className="text-xs text-slate-500 font-mono tabular-nums">
                {new TextEncoder().encode(yamlContent).byteLength} B
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={handleSaveYamlOta}
                className="px-4 py-2 text-xs font-medium text-white bg-sky-600 rounded-lg hover:bg-sky-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
              >
                {busy ? 'Zapisywanie...' : 'Zapisz i przeładuj przez OTA'}
              </button>
            </div>
          </div>
        </section>
      </div>

      {/* Real OTA History */}
      <section className="bg-white border border-slate-200 rounded-lg">
        <div className="p-5 border-b border-slate-200">
          <h2 className="text-base font-semibold text-slate-900">
            Historia Wgranych Aktualizacji OTA
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-3 px-5">Czas</th>
                <th className="py-3 px-4">Plik</th>
                <th className="py-3 px-4">Metoda</th>
                <th className="py-3 px-4">SHA-256</th>
                <th className="py-3 px-4 text-right">Rozmiar</th>
                <th className="py-3 px-5 text-right">YAML Reload</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {status.otaHistory.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 px-5 text-center text-sm text-slate-500">
                    Brak wykonanych aktualizacji OTA w bieżącej sesji.
                  </td>
                </tr>
              ) : (
                status.otaHistory.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/70">
                    <td className="py-3 px-5 font-mono tabular-nums text-xs text-slate-500">
                      {item.ts}
                    </td>
                    <td className="py-3 px-4 font-mono text-xs font-medium text-slate-900">
                      {item.filename}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600">{item.method}</td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-500">
                      {item.sha256.slice(0, 14)}…
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-xs text-slate-700">
                      {item.sizeBytes} B
                    </td>
                    <td className="py-3 px-5 text-right text-xs text-slate-700">
                      {item.yamlReloaded ? 'Tak' : 'Binarny'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
