import type { EagleMigrationPreview, EagleMigrationResult } from "@swallow/shared";
import { useId, useState } from "react";
import { pickFolders } from "../../../platform/dialog";
import { inspectEagleLibrary, migrateEagleLibrary } from "../api";

function MigrationReport({ report }: { report: EagleMigrationPreview }) {
  return (
    <>
      <p>
        {report.candidates} 件、フォルダ {report.folders} 件、対象外 {report.skipped} 件
      </p>
      {report.protectedFolders > 0 && (
        <p>パスワード付きのフォルダとその配下 {report.protectedFolders} 件はコピー対象外です。</p>
      )}
      {report.issues.length > 0 && (
        <details>
          <summary>対象外の項目（{report.issues.length}件を表示）</summary>
          <ul className="import-report-failures">
            {report.issues.map(({ entry, reason }) => (
              <li key={entry}>
                {entry}: {reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

export function EagleMigration({ onOpen }: { onOpen: (path: string) => void }) {
  const nameId = useId();
  const [expanded, setExpanded] = useState(false);
  const [source, setSource] = useState<string | null>(null);
  const [name, setName] = useState("Eagle から移行");
  const [preview, setPreview] = useState<EagleMigrationPreview | null>(null);
  const [result, setResult] = useState<EagleMigrationResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const inspect = async () => {
    setBusy(true);
    try {
      const [selected] = await pickFolders({ title: "Eagle ライブラリを選択" });
      if (!selected) return;
      setResult(null);
      setError(null);
      setSource(selected);
      setPreview(null);
      setPreview(await inspectEagleLibrary(selected));
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const migrate = async () => {
    if (!source || !preview || preview.candidates === 0 || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const [parent] = await pickFolders({ title: "新しいライブラリを作る親フォルダを選択" });
      if (!parent) return;
      setResult(await migrateEagleLibrary(source, parent, name.trim(), preview));
      setPreview(null);
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  const report = result?.report ?? preview;
  return (
    <section aria-label="Eagle ライブラリ移行">
      <button
        type="button"
        className="push-button"
        aria-expanded={expanded}
        disabled={busy}
        onClick={() => setExpanded((open) => !open)}
      >
        Eagle から移行…
      </button>
      {expanded && (
        <div className="import-report">
          <p>Eagle を閉じ、同期されないローカルコピーを選んでください。元データは変更しません。</p>
          <button
            type="button"
            className="push-button"
            disabled={busy}
            onClick={() => void inspect()}
          >
            Eagle ライブラリを選んで事前確認…
          </button>
          {source && <p>{source}</p>}
          <div role="status">
            {busy && "処理中です。Swallow を終了せずお待ちください。"}
            {result ? "コピー完了" : preview && "事前確認"}
            {report && <MigrationReport report={report} />}
          </div>
          {error && <p role="alert">{error}</p>}
          {preview && preview.candidates > 0 && (
            <div className="library-actions">
              <label htmlFor={nameId}>新しいライブラリ名</label>
              <input
                id={nameId}
                value={name}
                disabled={busy}
                onChange={(event) => setName(event.target.value)}
              />
              <button
                type="button"
                className="push-button"
                disabled={busy || !name.trim()}
                onClick={() => void migrate()}
              >
                コピー先を選んでコピー…
              </button>
            </div>
          )}
          {result && (
            <button
              type="button"
              className="push-button"
              disabled={busy}
              onClick={() => {
                setExpanded(false);
                onOpen(result.library.path);
              }}
            >
              コピーしたライブラリを開く
            </button>
          )}
        </div>
      )}
    </section>
  );
}
