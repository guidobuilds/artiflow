import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import {
  Choice,
  MessagePanel,
  Note,
  Panel,
  Row,
  SetupPanel,
  TestRecipientField,
  TransportForm,
} from "@/components/app/admin-email-forms.tsx";
import { AdminShell } from "@/components/app/admin-shell.tsx";
import { PageHeader } from "@/components/app/app-shell.tsx";
import { DeliveryMessage } from "@/components/app/delivery-message.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Eyebrow } from "@/components/ui/eyebrow.tsx";
import { Tag } from "@/components/ui/tag.tsx";
import { TextLink } from "@/components/ui/text-link.tsx";
import {
  EMAIL_TRANSPORTS,
  dayOf,
  deliveryState,
  disableEmailDelivery,
  draftFromEmailConfiguration,
  readEmailConfiguration,
  readinessStatement,
  saveEmailConfiguration,
  savedNotice,
  switchingStatement,
  testingNotice,
  transportLabel,
  type EmailConfiguration,
  type EmailDraft,
  type EmailFieldErrors,
  type EmailSaveFailure,
} from "./admin-email-client.ts";
import type { DeliveryNotice } from "./email-delivery.ts";
import { useAdminConfiguration } from "./query/held.ts";
import { queryKeys } from "./query/keys.ts";

const LEDE =
  "How this instance sends invitations and password reset links. Nothing here is saved until a test email has been sent with it.";
const UNCONFIGURED =
  "This instance sends no email yet. Invitations and reset links appear once on screen, and you share them yourself.";
const CHOOSE = "Choose a transport to have them emailed; the link stays on screen either way.";

function SavedPanel({ configuration }: { configuration: EmailConfiguration }) {
  const { transport, provenance, revision } = configuration;
  if (transport === null || provenance === null) {
    return (
      <Panel title="Saved configuration">
        <Row label="Revision">Not stored yet</Row>
        <Row label="Provenance">Not stored yet.</Row>
      </Panel>
    );
  }
  const changed = dayOf(provenance.at);
  return (
    <Panel title="Saved configuration">
      <Row label="Delivery">
        {configuration.enabled ? "Enabled" : `Disabled on ${changed}. Settings and secrets stay stored.`}
      </Row>
      <Row label="Transport">{transportLabel(transport)}</Row>
      <Row label="Sender">{`${configuration.displayName} <${configuration.transports[transport].sender}>`}</Row>
      <Row label="Last verified">
        {configuration.verifiedAt === null
          ? "Never verified."
          : `A test email was sent on ${dayOf(configuration.verifiedAt)}.`}
      </Row>
      <Row label="Revision">{`Revision ${revision ?? 0}`}</Row>
      <Row label="Provenance">{`Set by an administrator on ${changed}.`}</Row>
    </Panel>
  );
}

export default function AdminEmailPage() {
  const client = useQueryClient();
  const email = useAdminConfiguration(queryKeys.admin.email, () => readEmailConfiguration());
  const configuration = email.value;
  const [draft, setDraft] = useState<EmailDraft | null>(null);
  const [enabling, setEnabling] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [errors, setErrors] = useState<EmailFieldErrors>({});
  const [switchNotice, setSwitchNotice] = useState<DeliveryNotice | null>(null);
  const [saveNotice, setSaveNotice] = useState<DeliveryNotice | null>(null);
  const [busy, setBusy] = useState<"testing" | "disabling" | null>(null);
  if (configuration !== null && draft === null) setDraft(draftFromEmailConfiguration(configuration));

  if (configuration === null || draft === null) return <AdminShell section="email" gate={email.gate} />;

  const begin = (next: "testing" | "disabling") => {
    setBusy(next);
    setErrors({});
    setSwitchNotice(null);
    setSaveNotice(null);
  };

  const adopt = (value: EmailConfiguration) => {
    email.setValue(value);
    client.setQueryData(queryKeys.admin.email, { ok: true, value });
    void client.invalidateQueries({
      queryKey: queryKeys.admin.all,
      predicate: (query) => query.queryKey[1] !== "email",
    });
  };

  const refuse = (result: EmailSaveFailure, show: (notice: DeliveryNotice) => void) => {
    if (result.signInRequired) {
      email.setGate({ kind: "refused", message: result.error, signInRequired: true });
      return;
    }
    if (result.refreshed !== null) {
      adopt(result.refreshed);
      setDraft(draftFromEmailConfiguration(result.refreshed, draft.testRecipient));
      setEnabling(false);
    }
    setErrors(result.fields);
    show({ tone: "alert", text: result.error });
  };

  const save = async () => {
    if (busy !== null) return;
    begin("testing");
    const recipient = draft.testRecipient.trim();
    const result = await saveEmailConfiguration(configuration, draft);
    setBusy(null);
    if (!result.ok) {
      refuse(result, setSaveNotice);
      return;
    }
    adopt(result.value);
    setDraft(draftFromEmailConfiguration(result.value, recipient));
    setEnabling(false);
    setSetupOpen(false);
    setSaveNotice({ tone: "status", text: savedNotice(result.value, recipient) });
  };

  const disable = async () => {
    if (busy !== null) return;
    begin("disabling");
    const result = await disableEmailDelivery(configuration.revision);
    setBusy(null);
    if (!result.ok) {
      refuse(result, setSwitchNotice);
      return;
    }
    adopt(result.value);
    setSwitchNotice({
      tone: "status",
      text: "Disabled. Invitations and reset links are no longer emailed. Nothing else was changed.",
    });
  };

  const chooseDelivery = (next: "enabled" | "disabled") => {
    if (next === "disabled" && configuration.enabled) {
      void disable();
      return;
    }
    setSwitchNotice(null);
    setSaveNotice(null);
    setEnabling(next === "enabled" && !configuration.enabled);
  };

  const stored = configuration.transport !== null;
  const usable = configuration.readiness.encryptionKey;
  const locked = busy !== null || !usable;
  const off = stored && !configuration.enabled && !enabling;
  const state = deliveryState(configuration);
  const readiness = readinessStatement(configuration);
  const switching = switchingStatement(configuration, draft);
  const guided = draft.transport === "microsoft" || draft.transport === "google" ? draft.transport : null;
  const form = { configuration, draft, errors, disabled: locked, onChange: setDraft };

  return (
    <AdminShell section="email" gate={email.gate}>
      <section className="grid w-full max-w-[780px] grid-cols-[minmax(0,1fr)] gap-[18px] px-7 pt-[30px] pb-10 max-[760px]:px-4 max-[760px]:pt-[22px]">
        <div className="grid gap-1.5">
          <Eyebrow>Delivery</Eyebrow>
          <PageHeader title="Email" lede={LEDE} />
        </div>
        {readiness === null ? null : (
          <p
            role="status"
            className="rounded-md border border-line-strong bg-surface px-4 py-3 text-[13px] text-fg-muted"
          >
            {readiness}
          </p>
        )}
        <Panel title="Transport">
          {stored ? (
            <Row label="Email delivery">
              <Choice
                label="Email delivery"
                options={[
                  { value: "enabled", label: "Enabled" },
                  { value: "disabled", label: "Disabled" },
                ]}
                value={off ? "disabled" : "enabled"}
                disabled={busy !== null || (!usable && !configuration.enabled)}
                onChange={chooseDelivery}
              />
            </Row>
          ) : null}
          <DeliveryMessage notice={switchNotice} />
          {enabling ? (
            <Note>Delivery turns on when a test email is accepted. Until then, nothing is emailed.</Note>
          ) : null}
          <Row label="Delivering now">
            <Tag on={state.delivering}>{state.label}</Tag>
          </Row>
          <Row label="Send through">
            <Choice
              label="Send through"
              options={EMAIL_TRANSPORTS.map((entry) => ({ value: entry, label: transportLabel(entry) }))}
              value={draft.transport}
              disabled={locked}
              onChange={(transport) => {
                setDraft({ ...draft, transport });
                setErrors({});
                setSaveNotice(null);
                setSetupOpen(false);
              }}
            />
          </Row>
          {switching === null ? null : <Note>{switching}</Note>}
          {stored || draft.transport !== null ? null : (
            <Note>{usable ? `${UNCONFIGURED} ${CHOOSE}` : UNCONFIGURED}</Note>
          )}
        </Panel>
        {guided === null ? null : (
          <SetupPanel
            transport={guided}
            open={setupOpen || !configuration.transports[guided].credentialConfigured}
            onOpen={() => setSetupOpen(true)}
          />
        )}
        {draft.transport === null ? null : (
          <>
            <TransportForm {...form} />
            <MessagePanel {...form} />
          </>
        )}
        <SavedPanel configuration={configuration} />
        {draft.transport === null || !usable ? null : (
          <Panel title="Test and save">
            {off ? (
              <Note>
                Delivery is disabled, so nothing here can be saved yet. Set Email delivery to Enabled to send a test
                email with these settings and turn delivery back on.
              </Note>
            ) : (
              <TestRecipientField {...form} />
            )}
            <div>
              <Button variant="primary" disabled={locked || off} onClick={() => void save()}>
                {busy === "testing" ? "Sending test email…" : "Save and send test email"}
              </Button>
            </div>
            <DeliveryMessage
              notice={
                busy === "testing" ? { tone: "status", text: testingNotice(draft.testRecipient.trim()) } : saveNotice
              }
            />
          </Panel>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <TextLink href="/admin/invitations">Back to invitations</TextLink>
          <TextLink href="/">Back to your library</TextLink>
        </div>
      </section>
    </AdminShell>
  );
}
