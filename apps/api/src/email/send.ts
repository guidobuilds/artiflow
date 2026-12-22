import { sendFailure, type EmailMessage, type EmailSendResult, type EmailTransport } from "./transport.ts";

export const EMAIL_ATTEMPTS = 2;
export const EMAIL_ATTEMPT_TIMEOUT_MS = 10_000;
export const EMAIL_RETRY_DELAY_MS = 1_000;

export type SendPolicy = { attemptTimeoutMs?: number; retryDelayMs?: number };

async function attempt(transport: EmailTransport, message: EmailMessage, timeoutMs: number): Promise<EmailSendResult> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<EmailSendResult>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(sendFailure("timeout", true));
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      transport.send(message, controller.signal).catch(() => sendFailure("rejected")),
      expired,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function sendWithRetry(
  transport: EmailTransport,
  message: EmailMessage,
  policy: SendPolicy = {},
): Promise<EmailSendResult> {
  const timeoutMs = policy.attemptTimeoutMs ?? EMAIL_ATTEMPT_TIMEOUT_MS;
  const delayMs = policy.retryDelayMs ?? EMAIL_RETRY_DELAY_MS;
  let result = await attempt(transport, message, timeoutMs);
  for (let made = 1; made < EMAIL_ATTEMPTS && !result.ok && result.transient; made += 1) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    result = await attempt(transport, message, timeoutMs);
  }
  return result;
}
