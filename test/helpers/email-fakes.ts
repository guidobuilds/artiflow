import type {
  EmailMessage,
  EmailSendResult,
  EmailTransportConfig,
  EmailTransportFactory,
} from "../../apps/api/src/email/transport.ts";

export type SentEmail = { config: EmailTransportConfig; message: EmailMessage };

export type EmailRecorder = {
  sent: SentEmail[];
  answer: EmailSendResult;
  onSend: (() => Promise<void>) | null;
  createTransport: EmailTransportFactory;
  reset(): void;
};

const ACCEPTED: EmailSendResult = { ok: true, providerMessageId: "fake-message-1" };

export function emailRecorder(): EmailRecorder {
  const recorder: EmailRecorder = {
    sent: [],
    answer: ACCEPTED,
    onSend: null,
    createTransport: (config) => ({
      async send(message) {
        recorder.sent.push({ config, message });
        await recorder.onSend?.();
        return recorder.answer;
      },
    }),
    reset() {
      recorder.sent = [];
      recorder.answer = ACCEPTED;
      recorder.onSend = null;
    },
  };
  return recorder;
}

export function linkIn(message: EmailMessage): string {
  return message.text.split("\n").find((line) => line.includes("#token=")) ?? "";
}
