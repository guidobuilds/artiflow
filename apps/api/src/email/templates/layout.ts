import { DEFAULT_EMAIL_DISPLAY_NAME } from "@artiflow/contracts/settings";

import { singleLine } from "../transport.ts";

export type EmailBranding = { displayName: string; subjectPrefix: string; publicOrigin: string };
export type RenderedEmail = { subject: string; text: string; html: string };

export type EmailContent = {
  subject: string;
  heading: string;
  paragraphs: string[];
  action?: { label: string; url: string };
  notes: string[];
};

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ESCAPES[character] ?? character);
}

function paragraph(text: string, style: string): string {
  return `<p style="margin:0 0 16px;${style}">${escapeHtml(text)}</p>`;
}

export function renderEmail(content: EmailContent, branding: EmailBranding): RenderedEmail {
  const sender = singleLine(branding.displayName) || DEFAULT_EMAIL_DISPLAY_NAME;
  const signature = `Sent by ${sender} from ${branding.publicOrigin}`;
  const subject = singleLine(`${singleLine(branding.subjectPrefix)} ${content.subject}`);
  const { action } = content;

  const text = [
    content.heading,
    ...content.paragraphs,
    ...(action === undefined ? [] : [`${action.label}:\n${action.url}`]),
    ...content.notes,
    `-- \n${signature}`,
  ].join("\n\n");

  const button =
    action === undefined
      ? ""
      : `<p style="margin:24px 0;"><a href="${escapeHtml(action.url)}" style="display:inline-block;padding:12px 20px;border-radius:8px;background:#161c18;color:#ffffff;text-decoration:none;font-weight:600;">${escapeHtml(action.label)}</a></p>` +
        paragraph(
          "If the button does not work, copy this address into your browser:",
          "color:#5b635e;font-size:13px;",
        ) +
        `<p style="margin:0 0 24px;font-size:13px;word-break:break-all;">${escapeHtml(action.url)}</p>`;

  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(subject)}</title></head>` +
    `<body style="margin:0;padding:24px;background:#f4f4f2;color:#161c18;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:15px;line-height:1.5;">` +
    `<div style="max-width:560px;margin:0 auto;padding:32px;border-radius:12px;background:#ffffff;">` +
    `<h1 style="margin:0 0 16px;font-size:20px;">${escapeHtml(content.heading)}</h1>` +
    content.paragraphs.map((entry) => paragraph(entry, "")).join("") +
    button +
    content.notes.map((entry) => paragraph(entry, "color:#5b635e;font-size:13px;")).join("") +
    `<p style="margin:24px 0 0;color:#5b635e;font-size:12px;">${escapeHtml(signature)}</p>` +
    `</div></body></html>`;

  return { subject, text, html };
}
