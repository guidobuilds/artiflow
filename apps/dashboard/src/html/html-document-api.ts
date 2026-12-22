import { manageRequest, type ManageResult } from "../lib/auth-client.ts";

export const HTML_FRAME_SANDBOX = "allow-scripts";

export type HtmlDocument = {
  revisionId: string;
  revisionNumber: number;
  sha256: string;
  nonce: string;
  html: string;
  canComment: boolean;
};

export type HtmlFrameProps = {
  sandbox: typeof HTML_FRAME_SANDBOX;
  referrerPolicy: "no-referrer";
  srcDoc: string;
};

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const positive = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 0;

export function htmlDocumentPath(id: string, revision: string | null): string {
  const base = `/api/artifacts/${encodeURIComponent(id)}/document`;
  return revision === null || revision === "" ? base : `${base}?revision=${encodeURIComponent(revision)}`;
}

export function parseHtmlDocument(body: unknown): HtmlDocument | null {
  if (!record(body)) return null;
  if (typeof body.revisionId !== "string" || body.revisionId === "") return null;
  if (!positive(body.revisionNumber)) return null;
  if (typeof body.sha256 !== "string" || body.sha256 === "") return null;
  if (typeof body.nonce !== "string" || body.nonce === "") return null;
  if (typeof body.html !== "string") return null;
  if (typeof body.canComment !== "boolean") return null;
  return {
    revisionId: body.revisionId,
    revisionNumber: body.revisionNumber,
    sha256: body.sha256,
    nonce: body.nonce,
    html: body.html,
    canComment: body.canComment,
  };
}

export function htmlFrameProps(html: string): HtmlFrameProps {
  return { sandbox: HTML_FRAME_SANDBOX, referrerPolicy: "no-referrer", srcDoc: html };
}

export const getHtmlDocument = (id: string, revision: string | null): Promise<ManageResult<HtmlDocument>> =>
  manageRequest(htmlDocumentPath(id, revision), "GET", parseHtmlDocument);
