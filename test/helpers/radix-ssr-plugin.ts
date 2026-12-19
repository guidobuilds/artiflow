import type { Plugin } from "vite";

const DROPDOWN = "\0radix-dropdown-ssr";
const POPOVER = "\0radix-popover-ssr";
const TOOLTIP = "\0radix-tooltip-ssr";

const shims: Record<string, string> = {
  [DROPDOWN]: `
import { createElement as h, Fragment } from "react";

const asChild = ({ asChild, children }) => (asChild && children ? children : h("button", null, children));
const item = ({ children, disabled, ...rest }) =>
  h(
    "div",
    {
      role: "menuitem",
      "aria-disabled": rest["aria-disabled"] !== undefined || disabled === true ? true : undefined,
      disabled: disabled === true ? "" : undefined,
      "data-disabled": disabled === true ? "" : undefined,
    },
    children,
  );

export const Root = ({ children }) => h(Fragment, null, children);
export const Trigger = asChild;
export const Portal = ({ children }) => h(Fragment, null, children);
export const Content = ({ children, label }) => h("div", { role: "menu", "aria-label": label }, children);
export const Item = item;
export const CheckboxItem = ({ children, disabled, checked, ...rest }) =>
  h(
    "div",
    {
      role: "menuitemcheckbox",
      "aria-checked": checked,
      "aria-disabled": rest["aria-disabled"] !== undefined || disabled === true ? true : undefined,
      disabled: disabled === true ? "" : undefined,
      "data-disabled": disabled === true ? "" : undefined,
    },
    children,
  );
export const RadioGroup = ({ children }) => h(Fragment, null, children);
export const RadioItem = ({ children, disabled, checked, ...rest }) =>
  h(
    "div",
    {
      role: "menuitemradio",
      "aria-checked": checked,
      "aria-disabled": rest["aria-disabled"] !== undefined || disabled === true ? true : undefined,
      disabled: disabled === true ? "" : undefined,
      "data-disabled": disabled === true ? "" : undefined,
    },
    children,
  );
export const Separator = () => h("hr");
export const Label = ({ children }) => h("div", null, children);
export const Sub = ({ children }) => h(Fragment, null, children);
export const SubTrigger = asChild;
export const SubContent = ({ children }) => h("div", null, children);
export const ItemIndicator = ({ children }) => h(Fragment, null, children);
`,
  [POPOVER]: `
import { createElement as h, Fragment } from "react";

const asChild = ({ asChild, children }) => (asChild && children ? children : h("button", null, children));

export const Root = ({ children }) => h(Fragment, null, children);
export const Trigger = asChild;
export const Anchor = asChild;
export const Portal = ({ children }) => h(Fragment, null, children);
export const Content = ({ children }) => h("div", { "data-ssr-popover": "" }, children);
`,
  [TOOLTIP]: `
import { createElement as h, Fragment } from "react";

const asChild = ({ asChild, children }) => (asChild && children ? children : h("button", null, children));

export const Provider = ({ children }) => h(Fragment, null, children);
export const Root = ({ children }) => h(Fragment, null, children);
export const Trigger = asChild;
export const Portal = ({ children }) => h(Fragment, null, children);
export const Content = ({ children }) => h("span", { "data-ssr-tooltip": "" }, children);
`,
};

export const radixSsrPlugin = (): Plugin => ({
  name: "artiflow-radix-ssr-shim",
  enforce: "pre",
  resolveId(id) {
    if (id === "@radix-ui/react-dropdown-menu") return DROPDOWN;
    if (id === "@radix-ui/react-popover") return POPOVER;
    if (id === "@radix-ui/react-tooltip") return TOOLTIP;
    return null;
  },
  load(id) {
    return shims[id] ?? null;
  },
});
