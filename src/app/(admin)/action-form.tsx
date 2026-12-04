"use client";

import { startTransition, useActionState, useEffect, useRef, type FormEvent, type ReactNode } from "react";
import type { FormState } from "@/lib/form-state";

type Props = {
  action: (form: FormData) => Promise<FormState>;
  submit: string;
  className?: string;
  children?: ReactNode;
};

export function ActionForm({ action, submit, className, children }: Props) {
  const [state, dispatch, pending] = useActionState((_: FormState, form: FormData) => action(form), {});

  const formRef = useRef<HTMLFormElement>(null);

  // Наступна дія потребує нового підтвердження: випадковий другий клік не повторить її.
  useEffect(() => {
    const box = formRef.current?.querySelector<HTMLInputElement>('input[name="confirm"]');
    if (state.saved && !state.errors && box) box.checked = false;
  }, [state]);

  // Не через <form action>: так React не скидає поля після помилки.
  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    startTransition(() => dispatch(form));
  }

  return (
    // method="post": відправка до гідрації не покладе значення полів в URL.
    <form ref={formRef} method="post" onSubmit={onSubmit} className={className}>
      {children}
      <button disabled={pending}>{submit}</button>
      {state.errors && (
        <ul className="error" role="alert">
          {state.errors.map((e) => <li key={e}>{e}</li>)}
        </ul>
      )}
      {state.secret ? (
        <p role="status">
          Новий ключ (показується лише зараз, скопіюйте):<br />
          <code>{state.secret}</code>
        </p>
      ) : (
        state.saved && <p role="status">Збережено.</p>
      )}
    </form>
  );
}

export function Confirmation() {
  return (
    <>
      <label>
        Причина
        <input name="reason" required minLength={3} maxLength={500} />
      </label>
      <label className="inline">
        <input type="checkbox" name="confirm" required /> Підтверджую
      </label>
    </>
  );
}
