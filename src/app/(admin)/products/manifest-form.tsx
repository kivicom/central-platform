"use client";

import { useActionState, useMemo, useState } from "react";
import { previewManifest, publishManifest } from "./actions";
import type { ManifestState } from "./state";

const MAX_BYTES = 64 * 1024;

/** Короткий опис JSON для підказки під полем: що саме завантажено, ще до перевірки на сервері. */
function glance(source: string): { ok: true; text: string } | { ok: false; text: string } | null {
  if (!source.trim()) return null;
  try {
    const m = JSON.parse(source) as { name?: unknown; slug?: unknown; version?: unknown };
    const parts = [m.name, m.slug && `(${String(m.slug)})`, m.version && `версія ${String(m.version)}`].filter(Boolean);
    return { ok: true, text: parts.length ? parts.join(" ") : "JSON без name/slug/version" };
  } catch {
    return { ok: false, text: "Це не схоже на коректний JSON" };
  }
}

export function ManifestForm({ targetSlug = "" }: { targetSlug?: string }) {
  const [state, dispatch, pending] = useActionState(
    async (previous: ManifestState, form: FormData): Promise<ManifestState> => {
      if (form.get("intent") !== "publish") return previewManifest(form);
      // Після помилки публікації preview лишається, щоб виправити лише причину чи підтвердження.
      return { ...(await publishManifest(form)), preview: previous.preview };
    },
    {} as ManifestState,
  );
  // Контрольовані поля: React скидає неконтрольовані після action.
  const [source, setSource] = useState("");
  const [reason, setReason] = useState("");
  const [checked, setChecked] = useState("");
  const [fileName, setFileName] = useState("");
  const [fileError, setFileError] = useState("");
  const [open, setOpen] = useState(true);
  const preview = checked === source ? state.preview : undefined;
  const info = useMemo(() => glance(source), [source]);

  async function load(file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_BYTES) { setFileError("Файл більший за 64 KiB"); return; }
    setFileError("");
    setFileName(file.name);
    setSource(await file.text());
    setOpen(false);
  }

  return (
    <form
      className="wide manifest"
      action={(form) => {
        setChecked(source);
        dispatch(form);
      }}
    >
      <input type="hidden" name="targetSlug" value={targetSlug} />

      <section className="card step">
        <h2><span className="num">1</span> Manifest</h2>
        <label>
          Файл manifest (.json)
          <input type="file" accept=".json,application/json" onChange={(e) => load(e.target.files?.[0])} />
        </label>
        {fileError && <p className="error" role="alert">{fileError}</p>}
        {info && (
          <p className={info.ok ? "found" : "error"}>
            {info.ok ? "✓" : "✗"} {fileName && info.ok ? `${fileName}: ` : ""}{info.text}
          </p>
        )}
        <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
          <summary>JSON вручну або перегляд</summary>
          <label>
            Manifest (JSON)
            <textarea name="source" rows={16} spellCheck={false} required value={source} onChange={(e) => setSource(e.target.value)} />
          </label>
        </details>
        {/* Поле лишається в формі навіть коли details згорнуто: textarea не видаляється з DOM. */}
        <div className="actions">
          <button className="button primary" name="intent" value="preview" disabled={pending || !source.trim()}>
            {pending ? "Перевіряю…" : "Перевірити"}
          </button>
        </div>
        {state.errors && (
          <ul className="error" role="alert">
            {state.errors.map((e) => <li key={e}>{e}</li>)}
          </ul>
        )}
      </section>

      {preview && (
        <>
          <section className="card step">
            <h2><span className="num">2</span> Що буде опубліковано</h2>
            <p><strong>{preview.name}</strong> <code>{preview.slug}</code> <span className="badge ok">{preview.version}</span></p>
            <dl className="facts">
              <div><dt>Features</dt><dd>{preview.features}</dd></div>
              <div><dt>Компоненти</dt><dd>{preview.components.join(", ")}</dd></div>
              {preview.expectedVersion && <div><dt>Поточна версія</dt><dd>{preview.expectedVersion}</dd></div>}
            </dl>
            {preview.expectedVersion && (
              <>
                <h3>Зміни відносно {preview.expectedVersion}</h3>
                <ul className="changes">
                  {preview.changes.length ? preview.changes.map((c) => <li key={c}>{c}</li>) : <li>лише номер версії</li>}
                </ul>
              </>
            )}
          </section>

          <section className="card step">
            <h2><span className="num">3</span> Публікація</h2>
            <input type="hidden" name="sha256" value={preview.sha256} />
            <input type="hidden" name="expectedVersion" value={preview.expectedVersion} />
            <label>
              Причина
              <input name="reason" minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Що змінилось і навіщо" />
            </label>
            <label className="inline">
              <input type="checkbox" name="confirm" /> Підтверджую публікацію незмінної версії: виправити її можна лише новою
            </label>
            <div className="actions">
              <button className="button primary" name="intent" value="publish" disabled={pending}>
                {pending ? "Публікую…" : `Опублікувати ${preview.version}`}
              </button>
            </div>
          </section>
        </>
      )}
    </form>
  );
}
