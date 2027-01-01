import type { GuiConfig } from "../gui-core.ts";

export type SettingsUi = Pick<UiLibrary, "frame" | "settingsList" | "settingsRow" | "text">;

export const settingsPage = {
  id: "artiflow",
  title: "Artiflow",
  icon: "globe",
  entries: [
    {
      id: "url",
      title: "Instance URL",
      description: "Plugin option url, /artiflow-setup or ARTIFLOW_URL; an HTTP(S) origin without a path.",
    },
  ],
};

export function renderSettingsView(ui: SettingsUi, config: GuiConfig): UiNode {
  const row = ui.settingsRow(
    {
      id: "url",
      title: "Instance URL",
      description: "Plugin option url, /artiflow-setup or ARTIFLOW_URL; an HTTP(S) origin without a path.",
    },
    ui.text(config.base ?? "Not configured", { color: config.base ? "text-base" : "text-weaker" }),
  );
  return ui.frame({ direction: "col", gap: 12, pad: 16, align: "start" }, [
    ui.settingsList({}, [row]),
    ui.text(
      'Set it with /artiflow-setup <origin>, the plugin option "url" in opencode.json, or ARTIFLOW_URL in the OpenCode server environment; options take precedence.',
      { color: "text-weak" },
    ),
  ]);
}
