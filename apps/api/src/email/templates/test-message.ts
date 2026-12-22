import { renderEmail, type EmailBranding, type RenderedEmail } from "./layout.ts";

export function renderTestEmail(input: { branding: EmailBranding }): RenderedEmail {
  return renderEmail(
    {
      subject: "Artiflow test email",
      heading: "Email delivery works",
      paragraphs: [
        "An administrator sent this message to check the email settings of an Artiflow instance. Invitations and password reset links will arrive the same way.",
      ],
      notes: ["There is nothing to do. If you did not expect this message, you can ignore it."],
    },
    input.branding,
  );
}
