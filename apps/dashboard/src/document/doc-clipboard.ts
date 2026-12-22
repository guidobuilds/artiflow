import { markdownClipboard } from "../components/editor/markdown-clipboard.ts";

export const docClipboard = (options: { editable: () => boolean }) => markdownClipboard(options);
