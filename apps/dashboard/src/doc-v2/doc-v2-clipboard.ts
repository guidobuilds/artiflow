import { markdownClipboard } from "../components/editor/markdown-clipboard.ts";

export const docV2Clipboard = (options: { editable: () => boolean }) => markdownClipboard(options);
