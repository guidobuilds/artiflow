import type { ReactNode } from "react";

import { Button, ButtonGroup } from "@/components/ui/button.tsx";
import { Field, Input, Textarea } from "@/components/ui/input.tsx";
import { Segmented, SegmentedItem } from "@/components/ui/segmented.tsx";
import { Tag } from "@/components/ui/tag.tsx";
import { TextLink } from "@/components/ui/text-link.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import {
  TLS_LABELS,
  secretNoun,
  secretState,
  transportLabel,
  type EmailConfiguration,
  type EmailDraft,
  type EmailFieldErrors,
  type EmailTlsMode,
  type EmailTransportName,
} from "../../admin-email-client.ts";

const GMAIL_SEND_SCOPE = "https://www.googleapis.com/auth/gmail.send";
const TLS_MODES: readonly EmailTlsMode[] = ["starttls", "implicit", "none"];

const TLS_HINTS: Record<Exclude<EmailTlsMode, "none">, string> = {
  starttls:
    "Starts in plain text and upgrades before the password or any message is sent. If the server cannot upgrade, nothing is sent. Usually port 587.",
  implicit: "Encrypted from the first byte. Usually port 465.",
};

export function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-lg border border-line bg-bg-raised" aria-label={title}>
      <h2 className="border-b border-line px-5 py-3.5 text-[15px] font-semibold tracking-[-0.02em]">{title}</h2>
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 p-5">{children}</div>
    </section>
  );
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
      <span className="text-[13px] text-fg-muted">{label}</span>
      <span className="min-w-0 text-[14px] [overflow-wrap:anywhere] text-fg">{children}</span>
    </div>
  );
}

export function Note({ children }: { children: ReactNode }) {
  return <p className="text-[13px] text-fg-muted">{children}</p>;
}

export function Choice<T extends string>({
  label,
  options,
  value,
  disabled,
  onChange,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  value: T | null;
  disabled: boolean;
  onChange: (next: T) => void;
}) {
  return (
    <Segmented label={label} className="max-w-full flex-wrap">
      {options.map((option) => (
        <SegmentedItem
          key={option.value}
          pressed={option.value === value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </SegmentedItem>
      ))}
    </Segmented>
  );
}

function TextField({
  id,
  label,
  value,
  onChange,
  disabled,
  error,
  hint,
  type,
  placeholder,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
  disabled: boolean;
  error?: string | undefined;
  hint?: string;
  type?: "email" | "password";
  placeholder?: string;
}) {
  return (
    <Field label={label} htmlFor={id} hint={hint} {...(error === undefined ? {} : { error })}>
      <Input
        id={id}
        name={id}
        type={type ?? "text"}
        value={value}
        placeholder={placeholder}
        aria-invalid={error === undefined ? undefined : true}
        autoComplete={type === "password" ? "new-password" : "off"}
        spellCheck={false}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

function Steps({ children }: { children: ReactNode }) {
  return <ol className="grid list-decimal gap-2 pl-5 text-[13px] text-fg-muted">{children}</ol>;
}

function Strong({ children }: { children: ReactNode }) {
  return <strong className="font-medium text-fg">{children}</strong>;
}

function MicrosoftSteps() {
  return (
    <>
      <Steps>
        <li>
          <Strong>Register an application</Strong> in the Microsoft Entra admin center, as a single-tenant application.
          No redirect URI is needed.
        </li>
        <li>
          <Strong>Add the Mail.Send permission</Strong> under API permissions, Microsoft Graph. Choose Application
          permissions, not Delegated.
        </li>
        <li>
          <Strong>Grant admin consent</Strong> for your organization on the same page.
        </li>
        <li>
          <Strong>Create a client secret</Strong> and copy its value. Entra shows the value once.
        </li>
      </Steps>
      <p className="rounded-md border border-line-strong bg-surface px-4 py-3 text-[13px] text-fg-muted">
        The consent in step 3 lets the application send as any mailbox in your tenant. Artiflow cannot check or narrow
        that. To limit it to the sender mailbox, an Exchange administrator uses RBAC for Applications, which Microsoft
        recommends, to assign a scoped Application Mail.Send role. The two grants add up, so with RBAC skip steps 2 and
        3, and remove that consent if it was already granted. New-ApplicationAccessPolicy is the legacy alternative.
        Changes can take up to two hours to apply.
      </p>
    </>
  );
}

function GoogleSteps() {
  const toast = useToast();
  const copy = () => {
    void navigator.clipboard?.writeText(GMAIL_SEND_SCOPE).then(
      () => toast.toast("Scope copied"),
      () => toast.toast("Copying failed. Select the scope and copy it manually."),
    );
  };
  return (
    <>
      <Steps>
        <li>
          <Strong>Enable the Gmail API</Strong> in a Google Cloud project.
        </li>
        <li>
          <Strong>Create a service account</Strong> in that project and download a JSON key for it.
        </li>
        <li>
          <Strong>Authorize the service account</Strong> in the Google Admin console, under Security, API controls,
          Domain-wide delegation. Use its numeric client ID, not its email address, and the scope below.
        </li>
      </Steps>
      <div className="flex min-w-0 gap-2">
        <p className="flex h-10 min-w-0 flex-1 items-center rounded-md border border-line bg-surface px-3 font-mono text-[12.5px] text-fg select-all">
          <span className="truncate">{GMAIL_SEND_SCOPE}</span>
        </p>
        <Button onClick={copy}>Copy scope</Button>
      </div>
      <Note>
        A new authorization can take up to 24 hours to apply. It lets the service account send as any user in your
        domain, so treat the key like a password.
      </Note>
    </>
  );
}

export function SetupPanel({
  transport,
  open,
  onOpen,
}: {
  transport: Exclude<EmailTransportName, "smtp">;
  open: boolean;
  onOpen: () => void;
}) {
  return (
    <Panel title={`${transportLabel(transport)} setup`}>
      {!open ? (
        <Row label="Permissions and credentials to create at the provider">
          <TextLink onClick={onOpen}>Show setup steps</TextLink>
        </Row>
      ) : transport === "microsoft" ? (
        <MicrosoftSteps />
      ) : (
        <GoogleSteps />
      )}
    </Panel>
  );
}

type FormProps = {
  configuration: EmailConfiguration;
  draft: EmailDraft;
  errors: EmailFieldErrors;
  disabled: boolean;
  onChange: (next: EmailDraft) => void;
};

function reentryHint(configuration: EmailConfiguration, draft: EmailDraft): string {
  const stored = configuration.transports.smtp.host;
  return stored.toLowerCase() === draft.smtp.host.trim().toLowerCase()
    ? "The stored password was saved for an encrypted connection and is not sent without one. Enter it again to use it here."
    : `The stored password was saved for ${stored} and is not sent to another host. Enter the password for the new one.`;
}

function SecretField({
  transport,
  configuration,
  draft,
  errors,
  disabled,
  onChange,
}: FormProps & { transport: EmailTransportName }) {
  const state = secretState(configuration, draft, transport);
  const noun = secretNoun(transport);
  const title = `${noun.charAt(0).toUpperCase()}${noun.slice(1)}`;
  const { secret } = draft[transport];
  const setSecret = (patch: { secret: string; changing: boolean }) =>
    onChange({ ...draft, [transport]: { ...draft[transport], ...patch } });
  const error =
    errors.email_credential_required ??
    (transport === "smtp" ? errors.email_credential_reentry_required : undefined) ??
    (transport === "google" ? errors.email_google_key_invalid : undefined);
  const id = `email-${transport}-secret`;
  const label = state === "none" ? title : `New ${noun}`;
  const hint = {
    none:
      transport === "google"
        ? "Paste the whole JSON file. It is stored encrypted once the test succeeds, and the private key is never shown again."
        : "Stored encrypted once the test succeeds. It is never shown again.",
    stored: "",
    change: "Replaces the stored one only if the test succeeds. Until then the stored one stays in use.",
    reentry: reentryHint(configuration, draft),
    unreadable: "Enter it again to replace the stored one.",
  }[state];
  const edit = (next: string) => setSecret({ secret: next, changing: draft[transport].changing });

  return (
    <>
      {state === "none" ? null : (
        <Row label={title}>
          {state === "reentry" ? (
            <Tag>Re-entry needed</Tag>
          ) : state === "unreadable" ? (
            <Tag>Cannot be read</Tag>
          ) : (
            <ButtonGroup>
              <Tag on>Configured</Tag>
              <Button
                size="sm"
                variant={state === "change" ? "ghost" : "secondary"}
                disabled={disabled}
                aria-label={state === "change" ? `Keep the stored ${noun}` : `Change the ${noun}`}
                onClick={() => setSecret({ secret: "", changing: state !== "change" })}
              >
                {state === "change" ? "Keep stored" : "Change"}
              </Button>
            </ButtonGroup>
          )}
        </Row>
      )}
      {state === "stored" ? null : transport === "google" ? (
        <Field label={label} htmlFor={id} hint={hint} {...(error === undefined ? {} : { error })}>
          <Textarea
            id={id}
            name={id}
            className="min-h-40 font-mono text-[12.5px]"
            value={secret}
            aria-invalid={error === undefined ? undefined : true}
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
            onChange={(event) => edit(event.target.value)}
          />
        </Field>
      ) : (
        <TextField
          id={id}
          type="password"
          label={label}
          value={secret}
          hint={hint}
          error={error}
          disabled={disabled}
          onChange={edit}
        />
      )}
    </>
  );
}

function MicrosoftPanel(props: FormProps) {
  const { draft, errors, disabled, onChange } = props;
  const set = (patch: Partial<EmailDraft["microsoft"]>) =>
    onChange({ ...draft, microsoft: { ...draft.microsoft, ...patch } });
  return (
    <Panel title="Microsoft 365 connection">
      <TextField
        id="email-tenant-id"
        label="Tenant ID"
        value={draft.microsoft.tenantId}
        hint="Directory (tenant) ID, on the application's Overview page."
        error={errors.email_tenant_id_invalid}
        disabled={disabled}
        onChange={(tenantId) => set({ tenantId })}
      />
      <TextField
        id="email-client-id"
        label="Client ID"
        value={draft.microsoft.clientId}
        hint="Application (client) ID, on the same page."
        error={errors.email_client_id_invalid}
        disabled={disabled}
        onChange={(clientId) => set({ clientId })}
      />
      <SecretField {...props} transport="microsoft" />
      <TextField
        id="email-microsoft-sender"
        type="email"
        label="Sender mailbox"
        value={draft.microsoft.sender}
        hint="An existing mailbox in the tenant."
        error={errors.email_sender_invalid}
        disabled={disabled}
        onChange={(sender) => set({ sender })}
      />
    </Panel>
  );
}

function GooglePanel(props: FormProps) {
  const { configuration, draft, errors, disabled, onChange } = props;
  const stored = configuration.transports.google;
  return (
    <Panel title="Google Workspace connection">
      <SecretField {...props} transport="google" />
      {stored.credentialConfigured ? (
        <>
          <Row label="Service account">
            <span className="font-mono text-[12.5px]">{stored.clientEmail}</span>
          </Row>
          <Row label="Client ID to authorize">
            <span className="font-mono text-[12.5px]">{stored.clientId}</span>
          </Row>
          <Row label="Key ID">
            <span className="font-mono text-[12.5px]">{stored.privateKeyId}</span>
          </Row>
        </>
      ) : null}
      <TextField
        id="email-google-sender"
        type="email"
        label="Sender mailbox"
        value={draft.google.sender}
        hint="A Workspace user in your domain. The service account sends as this user."
        error={errors.email_sender_invalid}
        disabled={disabled}
        onChange={(sender) => onChange({ ...draft, google: { ...draft.google, sender } })}
      />
    </Panel>
  );
}

function SmtpPanel(props: FormProps) {
  const { draft, errors, disabled, onChange } = props;
  const { smtp } = draft;
  const set = (patch: Partial<EmailDraft["smtp"]>) => onChange({ ...draft, smtp: { ...smtp, ...patch } });
  return (
    <Panel title="SMTP server">
      <div className="grid grid-cols-[minmax(0,1fr)_120px] gap-3">
        <TextField
          id="email-smtp-host"
          label="Host"
          value={smtp.host}
          placeholder="smtp.example.com"
          error={errors.email_smtp_host_invalid}
          disabled={disabled}
          onChange={(host) => set({ host })}
        />
        <TextField
          id="email-smtp-port"
          label="Port"
          value={smtp.port}
          error={errors.email_smtp_port_invalid}
          disabled={disabled}
          onChange={(port) => set({ port })}
        />
      </div>
      <Row label="Connection security">
        <Choice
          label="Connection security"
          options={TLS_MODES.map((mode) => ({ value: mode, label: TLS_LABELS[mode] }))}
          value={smtp.tls}
          disabled={disabled}
          onChange={(tls) => set({ tls })}
        />
      </Row>
      {smtp.tls === "none" ? (
        <p role="alert" className="text-[13px] text-danger-text">
          This connection is not encrypted. {smtp.authenticated ? "The password, every recipient" : "Every recipient"}{" "}
          and every account link cross the network in plain text. Use it only for a relay on a network you trust.
        </p>
      ) : (
        <Note>{TLS_HINTS[smtp.tls]}</Note>
      )}
      <Row label="Authentication">
        <Choice
          label="Authentication"
          options={[
            { value: "password", label: "Username and password" },
            { value: "none", label: "None" },
          ]}
          value={smtp.authenticated ? "password" : "none"}
          disabled={disabled}
          onChange={(next) => set({ authenticated: next === "password" })}
        />
      </Row>
      {smtp.authenticated ? (
        <>
          <TextField
            id="email-smtp-username"
            label="Username"
            value={smtp.username}
            error={errors.email_smtp_username_required}
            disabled={disabled}
            onChange={(username) => set({ username })}
          />
          <SecretField {...props} transport="smtp" />
        </>
      ) : null}
      <TextField
        id="email-smtp-sender"
        type="email"
        label="From address"
        value={smtp.sender}
        hint="The server must allow this account to send from it."
        error={errors.email_sender_invalid}
        disabled={disabled}
        onChange={(sender) => set({ sender })}
      />
    </Panel>
  );
}

export function TransportForm(props: FormProps) {
  switch (props.draft.transport) {
    case "microsoft":
      return <MicrosoftPanel {...props} />;
    case "google":
      return <GooglePanel {...props} />;
    case "smtp":
      return <SmtpPanel {...props} />;
    case null:
      return null;
  }
}

export function MessagePanel({ draft, errors, disabled, onChange }: FormProps) {
  return (
    <Panel title="Message">
      <TextField
        id="email-display-name"
        label="Display name"
        value={draft.displayName}
        hint={
          draft.transport === "microsoft"
            ? "The sender name people see. Microsoft 365 may show the mailbox's own name instead."
            : "The sender name people see."
        }
        disabled={disabled}
        onChange={(displayName) => onChange({ ...draft, displayName })}
      />
      <TextField
        id="email-reply-to"
        type="email"
        label="Reply-To"
        value={draft.replyTo}
        placeholder="it@example.com"
        hint="Optional. Where replies go when someone answers an invitation."
        error={errors.email_reply_to_invalid}
        disabled={disabled}
        onChange={(replyTo) => onChange({ ...draft, replyTo })}
      />
      <TextField
        id="email-subject-prefix"
        label="Subject prefix"
        value={draft.subjectPrefix}
        placeholder="[Acme]"
        hint="Optional. Added before every subject."
        disabled={disabled}
        onChange={(subjectPrefix) => onChange({ ...draft, subjectPrefix })}
      />
    </Panel>
  );
}

export function TestRecipientField({ draft, errors, disabled, onChange }: Omit<FormProps, "configuration">) {
  return (
    <TextField
      id="email-test-recipient"
      type="email"
      label="Send the test email to"
      value={draft.testRecipient}
      placeholder="you@example.com"
      hint="Any address you can check. If the provider accepts the test email, these settings are saved and take effect at once."
      error={errors.email_test_recipient_invalid}
      disabled={disabled}
      onChange={(testRecipient) => onChange({ ...draft, testRecipient })}
    />
  );
}
