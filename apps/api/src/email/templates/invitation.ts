import { INVITE_TTL_HOURS } from "../../invites/token.ts";
import { renderEmail, type EmailBranding, type RenderedEmail } from "./layout.ts";

export function renderInvitationEmail(input: { to: string; link: string; branding: EmailBranding }): RenderedEmail {
  return renderEmail(
    {
      subject: "You are invited to Artiflow",
      heading: "You are invited to Artiflow",
      paragraphs: [
        `An administrator invited ${input.to} to join an Artiflow instance. Open the link to choose your name and password.`,
      ],
      action: { label: "Accept the invitation", url: input.link },
      notes: [
        `This link expires in ${INVITE_TTL_HOURS} hours and works once. Do not forward it: anyone who has it can use it.`,
        "If you did not expect this invitation, you can ignore this email.",
      ],
    },
    input.branding,
  );
}
