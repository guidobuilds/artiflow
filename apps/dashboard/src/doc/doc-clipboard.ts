import { markdownClipboard } from "./markdown-clipboard.ts";

export const docClipboard = (options: { editable: () => boolean }) => markdownClipboard(options);
