import { GmailTransport } from "./google.ts";
import { MicrosoftGraphTransport } from "./microsoft.ts";
import { SmtpTransport } from "./smtp.ts";
import type { EmailTransport, EmailTransportConfig } from "./transport.ts";

export function createEmailTransport(config: EmailTransportConfig): EmailTransport {
  switch (config.transport) {
    case "microsoft":
      return new MicrosoftGraphTransport(config);
    case "google":
      return new GmailTransport(config);
    case "smtp":
      return new SmtpTransport(config);
  }
}
