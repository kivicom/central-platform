"use client";

import { useActionState, useState } from "react";
import { previewManifest, publishManifest } from "./actions";
import type { ManifestState } from "./state";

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
  const preview = checked === source ? state.preview : undefined;

  async function load(file: File | undefined) {
    if (!file) return;
    if (file.size > 64 * 1024) return alert("Файл більший за 64 KiB");
    setSource(await file.text());
  }

  return (
    <form
      className="wide"
      action={(form) => {
        setChecked(source);
        dispatch(form);
      }}
    >
      <input type="hidden" name="targetSlug" value={targetSlug} />
      <label>
        Файл manifest
        <input type="file" accept=".json,application/json" onChange={(e) => load(e.target.files?.[0])} />
      </label>
      <label>
        Manifest (JSON)
        <textarea name="source" rows={20} spellCheck={false} required value={source} onChange={(e) => setSource(e.target.value)} />
      </label>
      <button name="intent" value="preview" disabled={pending}>Перевірити</button>

      {state.errors && (
        <ul className="error" role="alert">
          {state.errors.map((e) => <li key={e}>{e}</li>)}
        </ul>
      )}

      {preview && (
        <section>
          <h2>{preview.name} ({preview.slug}) {preview.version}</h2>
          <p>Features: {preview.features}. Компоненти: {preview.components.join(", ")}.</p>
          {preview.expectedVersion && (
            <>
              <p>Зміни відносно {preview.expectedVersion}:</p>
              <ul>
                {preview.changes.length ? preview.changes.map((c) => <li key={c}>{c}</li>) : <li>лише version</li>}
              </ul>
            </>
          )}
          <input type="hidden" name="sha256" value={preview.sha256} />
          <input type="hidden" name="expectedVersion" value={preview.expectedVersion} />
          <label>
            Причина
            <input name="reason" minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          </label>
          <label className="inline">
            <input type="checkbox" name="confirm" /> Підтверджую публікацію незмінної версії
          </label>
          <button name="intent" value="publish" disabled={pending}>Опублікувати</button>
        </section>
      )}
    </form>
  );
}
