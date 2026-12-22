import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";

import {
  completePasswordReset,
  previewPasswordReset,
  resetPasswordError,
  RESET_PASSWORD_MISMATCH,
  RESET_REFUSED,
  tokenFromFragment,
} from "../lib/auth-client.ts";
import { queryKeys } from "../query/keys.ts";
import { BareShell } from "@/components/app/app-shell.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Field, Input } from "@/components/ui/input.tsx";
import { PasswordPolicyNotice, usePasswordPolicyReading } from "@/components/ui/password-policy-notice.tsx";
import { TextLink } from "@/components/ui/text-link.tsx";

type State =
  { kind: "checking" } | { kind: "ready"; email: string } | { kind: "refused"; message: string } | { kind: "done" };

const INCOMPLETE_LINK = "This password reset link is incomplete. Open the full link the operator sent you.";

function ResetLayout({ title, lede, children }: { title: string; lede?: ReactNode; children: ReactNode }) {
  return (
    <BareShell>
      <div className="grid flex-1 place-items-center px-4 py-10">
        <section className="grid w-full max-w-[380px] min-w-0 gap-4" aria-labelledby="reset-heading">
          <div className="grid gap-1.5">
            <h1 id="reset-heading" className="display text-[32px]">
              {title}
            </h1>
            {lede}
          </div>
          {children}
        </section>
      </div>
    </BareShell>
  );
}

export default function ResetPage({ hash = window.location.hash }: { hash?: string } = {}) {
  const [token] = useState(() => tokenFromFragment(hash));
  const policy = usePasswordPolicyReading();
  const preview = useQuery({
    queryKey: queryKeys.auth.passwordReset(token ?? ""),
    queryFn: () => previewPasswordReset(token ?? ""),
    enabled: token !== null,
  });
  const [override, setState] = useState<State | null>(null);
  const loaded: State =
    token === null
      ? { kind: "refused", message: INCOMPLETE_LINK }
      : preview.data === undefined
        ? { kind: "checking" }
        : preview.data.ok
          ? { kind: "ready", email: preview.data.value.email }
          : { kind: "refused", message: preview.data.error };
  const state = override ?? loaded;
  const [values, setValues] = useState({ password: "", confirmation: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting.current || token === null) return;
    setError("");
    const problem = resetPasswordError(values.password, values.confirmation);
    if (problem === RESET_PASSWORD_MISMATCH) {
      setError(problem);
      return;
    }
    submitting.current = true;
    setBusy(true);
    const completed = await completePasswordReset(token, values.password);
    setValues({ password: "", confirmation: "" });
    if (completed.ok) {
      setState({ kind: "done" });
      return;
    }
    if (completed.error === RESET_REFUSED) {
      setState({ kind: "refused", message: completed.error });
      return;
    }
    setError(completed.error);
    submitting.current = false;
    setBusy(false);
  };

  if (state.kind === "checking") {
    return (
      <ResetLayout title="Choose a new password">
        <p className="text-fg-muted">Checking this password reset link…</p>
      </ResetLayout>
    );
  }

  if (state.kind === "refused") {
    return (
      <ResetLayout title="Choose a new password">
        <p id="reset-error" role="alert" className="text-[13px] text-danger-text">
          {state.message}
        </p>
        <p className="text-[13px] text-fg-muted">
          Know your password? <TextLink href="/login">Sign in</TextLink>
        </p>
      </ResetLayout>
    );
  }

  if (state.kind === "done") {
    return (
      <ResetLayout title="Password changed">
        <p role="status" className="text-fg-muted">
          Your password was changed and every session that was open before now needs the new password.{" "}
          <TextLink href="/login">Go to sign in</TextLink>
        </p>
      </ResetLayout>
    );
  }

  return (
    <ResetLayout
      title="Choose a new password"
      lede={
        <p className="text-fg-muted">
          This link changes the password of the account below. Afterwards you sign in with the new password.
        </p>
      }
    >
      <div className="grid gap-2">
        <p className="text-[13px] font-medium text-fg-muted">Account</p>
        <p id="reset-email" className="text-[14px] break-all text-fg">
          {state.email}
        </p>
      </div>
      <form
        className="grid gap-4"
        onSubmit={submit}
        noValidate
        aria-busy={busy}
        aria-describedby={error ? "reset-error" : undefined}
      >
        <PasswordPolicyNotice reading={policy} />
        <Field label="New password" htmlFor="reset-password">
          <Input
            id="reset-password"
            name="new-password"
            type="password"
            autoComplete="new-password"
            value={values.password}
            onChange={(event) => setValues({ ...values, password: event.target.value })}
            disabled={busy}
            required
          />
        </Field>
        <Field label="Confirm new password" htmlFor="reset-confirmation">
          <Input
            id="reset-confirmation"
            name="confirm-password"
            type="password"
            autoComplete="new-password"
            value={values.confirmation}
            onChange={(event) => setValues({ ...values, confirmation: event.target.value })}
            disabled={busy}
            required
          />
        </Field>
        {error ? (
          <p id="reset-error" role="alert" className="text-[13px] text-danger-text">
            {error}
          </p>
        ) : null}
        <Button type="submit" variant="primary" className="mt-1 w-full" disabled={busy}>
          Set new password
        </Button>
      </form>
    </ResetLayout>
  );
}
