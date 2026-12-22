import { readFileSync } from "node:fs";

const STYLES = new URL("../../apps/dashboard/src/styles/", import.meta.url);

const expand = (file: string): string =>
  readFileSync(new URL(file, STYLES), "utf8").replace(/^@import "\.\/([a-z-]+\.css)";$/gm, (_, name: string) =>
    expand(name),
  );

export const dashboardCss = (): string => expand("globals.css");
