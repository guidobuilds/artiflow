import type { ViewerChrome } from "../model.ts";
import { LOGO_MARK } from "./theme.ts";

export type BarProps = {
  readonly chrome: ViewerChrome;
  readonly control?: string | undefined;
};

const controlCell = (control: string | undefined): string =>
  control === undefined ? "" : `<div class="vbar-cell vbar-actions" data-control="actions">${control}</div>\n`;

export const artifactBar = (props: BarProps): string =>
  props.chrome === "none"
    ? ""
    : `<header class="vbar">
<div class="vbar-cell vbar-brand">${LOGO_MARK}<span>artiflow</span></div>
${controlCell(props.control)}</header>`;
