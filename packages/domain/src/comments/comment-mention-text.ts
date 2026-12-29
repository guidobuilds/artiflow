import { DOC_MENTION_PATTERN, formatMentionToken } from "./doc-comments.ts";

export type CommentMention = {
  readonly start: number;
  readonly end: number;
  readonly id: string;
  readonly name: string;
};

export type CommentText = { readonly text: string; readonly mentions: readonly CommentMention[] };

export type CommentTextPart =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "mention"; readonly text: string; readonly id: string };

export type CommentTextEdit = { readonly value: CommentText; readonly caret: number };

export const EMPTY_COMMENT_TEXT: CommentText = { text: "", mentions: [] };

const mentionName = (name: string, id: string): string => {
  const clean = name
    .replace(/[\]\r\n]/g, "")
    .slice(0, 120)
    .trim();
  return clean === "" ? id : clean;
};

export const readCommentText = (body: string): CommentText => {
  const mentions: CommentMention[] = [];
  let text = "";
  let at = 0;
  for (const match of body.matchAll(DOC_MENTION_PATTERN)) {
    const [token, name = "", id = ""] = match;
    text += body.slice(at, match.index);
    const start = text.length;
    text += `@${name}`;
    mentions.push({ start, end: text.length, id, name });
    at = match.index + token.length;
  }
  return { text: text + body.slice(at), mentions };
};

export const writeCommentText = (value: CommentText): string => {
  let body = "";
  let at = 0;
  for (const mention of value.mentions) {
    body += value.text.slice(at, mention.start) + formatMentionToken(mention.name, mention.id);
    at = mention.end;
  }
  return body + value.text.slice(at);
};

export const commentTextParts = (value: CommentText): CommentTextPart[] => {
  const parts: CommentTextPart[] = [];
  let at = 0;
  for (const mention of value.mentions) {
    if (mention.start > at) parts.push({ kind: "text", text: value.text.slice(at, mention.start) });
    parts.push({ kind: "mention", text: value.text.slice(mention.start, mention.end), id: mention.id });
    at = mention.end;
  }
  if (at < value.text.length) parts.push({ kind: "text", text: value.text.slice(at) });
  return parts;
};

const replaceRange = (value: CommentText, from: number, to: number, inserted: CommentText): CommentText => {
  const shift = inserted.text.length - (to - from);
  return {
    text: value.text.slice(0, from) + inserted.text + value.text.slice(to),
    mentions: [
      ...value.mentions.filter((mention) => mention.end <= from),
      ...inserted.mentions.map((mention) => ({
        ...mention,
        start: mention.start + from,
        end: mention.end + from,
      })),
      ...value.mentions
        .filter((mention) => mention.start >= to && mention.end > from)
        .map((mention) => ({ ...mention, start: mention.start + shift, end: mention.end + shift })),
    ],
  };
};

export const editCommentText = (
  value: CommentText,
  nextText: string,
  nextCaret: number,
  options: { readonly wholeMentions?: boolean } = {},
): CommentTextEdit => {
  const previous = value.text;
  const limit = Math.min(previous.length, nextText.length);
  let suffix = 0;
  const longestSuffix = Math.min(limit, nextText.length - nextCaret);
  while (suffix < longestSuffix && previous[previous.length - 1 - suffix] === nextText[nextText.length - 1 - suffix])
    suffix += 1;
  let prefix = 0;
  while (prefix < limit - suffix && previous[prefix] === nextText[prefix]) prefix += 1;
  let from = prefix;
  let to = previous.length - suffix;
  const inserted = readCommentText(nextText.slice(prefix, nextText.length - suffix));
  if (to > from && options.wholeMentions !== false)
    for (const mention of value.mentions)
      if (mention.start < to && mention.end > from) {
        from = Math.min(from, mention.start);
        to = Math.max(to, mention.end);
      }
  const next = replaceRange(value, from, to, inserted);
  return { value: next, caret: from + inserted.text.length };
};

export const insertCommentMention = (
  value: CommentText,
  range: { readonly from: number; readonly to: number },
  person: { readonly id: string; readonly name: string },
): CommentTextEdit => {
  const name = mentionName(person.name, person.id);
  const mention = `@${name}`;
  const before = value.text.slice(0, range.from);
  const after = value.text.slice(range.to);
  const lead = before === "" || /\s$/.test(before) ? "" : " ";
  const tail = /^\s/.test(after) ? "" : " ";
  const start = lead.length;
  const next = replaceRange(value, range.from, range.to, {
    text: `${lead}${mention}${tail}`,
    mentions: [{ start, end: start + mention.length, id: person.id, name }],
  });
  return { value: next, caret: range.from + start + mention.length + 1 };
};

export const caretOutsideMention = (value: CommentText, caret: number, previous: number): number => {
  const inside = value.mentions.find((mention) => mention.start < caret && mention.end > caret);
  if (inside === undefined) return caret;
  if (previous <= inside.start) return inside.end;
  if (previous >= inside.end) return inside.start;
  return caret - inside.start < inside.end - caret ? inside.start : inside.end;
};
