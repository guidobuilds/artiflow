import { PASSWORD_RESET_TTL_HOURS } from "../../password-reset/token.ts";
import { renderEmail, type EmailBranding, type RenderedEmail } from "./layout.ts";

export function renderPasswordResetEmail(input: { to: string; link: string; branding: EmailBranding }): RenderedEmail {
  return renderEmail(
    {
      subject: "Reset your Artiflow password",
      heading: "Reset your Artiflow password",
      paragraphs: [
        `An administrator issued a password reset link for ${input.to}. Open it to choose a new password. Every open session of the account ends when you do.`,
      ],
      action: { label: "Choose a new password", url: input.link },
      notes: [
        `This link expires in ${PASSWORD_RESET_TTL_HOURS} hour and works once. It replaces any earlier reset link. Do not forward it: anyone who has it can use it.`,
        "If you did not ask for this, tell your administrator. Your password stays the same until the link is used.",
      ],
    },
    input.branding,
  );
}
