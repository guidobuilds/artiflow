import plugin from "@opencode/plugin";
import ui from "@opencode/ui";
import { artifactIdFromTab, artifactTabId } from "../gui-display.ts";
import { guiConfigReader, libraryUrl, matchingSession } from "../gui-core.ts";
import { artifactIcon } from "../gui-tab-model.ts";
import { renderArtifactView } from "./artifact-view.ts";
import { renderIndexView } from "./index-view.ts";
import { createPanelRpc } from "./rpc.ts";
import { SessionPanels } from "./session-panels.ts";
import { renderSettingsView, settingsPage } from "./settings-view.ts";
import { createWrittenHandler } from "./written.ts";

export default plugin.defineWindow((ctx) => {
  const server = ctx.GetService("Server");
  const sessions = ctx.GetService("Sessions");
  const layout = ctx.GetService("Layout");
  const system = ctx.GetService("System");
  const toast = ctx.GetService("Toast");
  const store = ctx.GetService("Store");
  const layoutStore = store.Value<{ mode: "grid" | "list" }>("index-layout", { mode: "grid" });

  const state = ctx.CreateSignal();
  const configSignal = ctx.CreateSignal();
  const tick = ctx.CreateSignal();
  let now = Date.now();
  const timer = setInterval(() => {
    now = Date.now();
    tick.Fire();
  }, 30_000);
  task.signal.addEventListener("abort", () => clearInterval(timer), { once: true });

  const rpc = createPanelRpc(
    (rpcId, method, input, options) => server.RpcAsync(rpcId, method, input, options),
    (seconds) => task.wait(seconds),
  );
  const directories = new Map<string, string>();
  const panels = new SessionPanels(
    (sessionID) => rpc.list(directories.get(sessionID) ?? "", sessionID),
    () => state.Fire(),
  );
  let lastDirectory: string | undefined;
  const configReader = guiConfigReader(ctx.options, undefined, async () => {
    const directory = sessions.Routed()?.directory ?? lastDirectory;
    if (!directory) throw new Error("No session is open");
    return rpc.configUrl(directory);
  });
  const reloadConfig = async () => {
    await configReader.refresh();
    if (!task.signal.aborted) configSignal.Fire();
  };

  const knownSessions = new Map<string, { id: string; serverId: string; directory: string }>();
  const refreshSession = (session: { id: string; directory: string }) => {
    directories.set(session.id, session.directory);
    void panels.refresh(session.id);
  };
  const refreshProps = (props: { sessionId: string; directory: string }) => {
    const session = { id: props.sessionId, serverId: "local", directory: props.directory };
    knownSessions.set(session.id, session);
    refreshSession(session);
  };
  const clientId = `panel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const handleWritten = createWrittenHandler({
    session: (sessionID) => matchingSession(sessions.List({ server: "local" }), sessionID),
    panels,
    refresh: (session) => {
      knownSessions.set(session.id, session);
      refreshSession(session);
    },
    openTab: (session, artifactId, mode) => {
      if (mode === "background") {
        layout.OpenPanel("main", {
          sessionId: session.id,
          instance: artifactTabId(artifactId),
          background: true,
        });
        return;
      }
      layout.OpenPanel("main", { sessionId: session.id, instance: artifactTabId(artifactId), mode: "select" });
    },
    toast: (title) => toast.Show({ title, variant: "success", persistent: false }),
    opened: (directory, input) => rpc.opened(directory, { ...input, clientId }),
    canEmbed: () => false,
  });

  const renderedSessions = new Set<string>();
  const ensureSessionRefresh = (props: { sessionId: string; directory: string }) => {
    if (renderedSessions.has(props.sessionId)) return;
    task.defer(() => {
      if (renderedSessions.has(props.sessionId)) return;
      renderedSessions.add(props.sessionId);
      lastDirectory = props.directory;
      refreshProps(props);
      void reloadConfig();
    });
  };

  server.OnEvent("rpc.artiflow.associated.written", { server: "local" }).Connect((event) => {
    void handleWritten(event.data);
  });
  server.Connected.Connect((connected) => {
    if (!connected) return;
    void reloadConfig();
    for (const session of knownSessions.values()) refreshSession(session);
  });
  sessions.RoutedChanged.Connect((session) => {
    if (session?.serverId !== "local") return;
    lastDirectory = session.directory;
    void reloadConfig();
  });
  void reloadConfig();

  ctx.AddCommand({
    id: "artiflow",
    title: "Artiflow: Open library in browser",
    slash: { name: "artiflow" },
    run: async () => {
      await configReader.refresh();
      configSignal.Fire();
      const config = configReader.current();
      if (config.base) system.OpenExternal(libraryUrl(config.base));
      else toast.Show({ title: "Artiflow", description: config.error ?? "Artiflow is not configured." });
    },
  });

  ctx.AddSettingsPage({
    id: settingsPage.id,
    title: settingsPage.title,
    icon: settingsPage.icon,
    entries: settingsPage.entries,
    render: (view) =>
      view.Memo("settings", configSignal.Version(), () => renderSettingsView(ui, configReader.current())),
  });

  ctx.AddPanel({
    id: "main",
    title: "Artifacts",
    icon: "globe",
    wide: true,
    list: (sessionId, open) => {
      state.Version();
      return panels.tabs(sessionId, open);
    },
    render: (view, props) => {
      const version = [
        props.sessionId,
        props.instance ?? "",
        props.width,
        props.height,
        state.Version(),
        configSignal.Version(),
        tick.Version(),
        layoutStore.Version(),
      ].join(":");
      return view.Memo("panel", version, () => {
        ensureSessionRefresh(props);
        const mode = layoutStore.Get().mode === "list" ? "list" : "grid";
        const artifactId = artifactIdFromTab(props.instance ?? "");
        if (!artifactId) {
          return renderIndexView({
            ui,
            width: props.width,
            mode,
            rows: panels.entries(props.sessionId),
            error: panels.error(props.sessionId),
            now,
            recent: (row) => panels.isRecent(props.sessionId, row, now),
            onMode: (next) => {
              layoutStore.Set({ mode: next });
              state.Fire();
            },
            onOpen: (row) =>
              layout.OpenPanel("main", {
                sessionId: props.sessionId,
                instance: artifactTabId(row.artifactId),
                mode: "select",
              }),
            onRetry: () => refreshProps(props),
          });
        }
        const entry = panels.entries(props.sessionId).find((row) => row.artifactId === artifactId);
        if (entry) task.defer(() => panels.markOpened(props.sessionId, artifactId, entry.at));
        return renderArtifactView({
          ui,
          artifactId,
          entry,
          config: configReader.current(),
          now,
          onOpen: (url) => system.OpenExternal(url),
          onReload: () => refreshProps(props),
        });
      });
    },
    onFocus: (props) => refreshProps(props),
    closedTab: (props) => {
      const artifactId = artifactIdFromTab(props.instance ?? "");
      if (!artifactId) return null;
      const entry = panels.entries(props.sessionId).find((row) => row.artifactId === artifactId);
      return {
        title: entry?.title ?? artifactId.slice(0, 8),
        icon: artifactIcon(entry?.kind),
        data: artifactId,
      };
    },
    onClose: (props) => {
      if (props.instance) panels.close(props.sessionId, props.instance);
    },
    restore: (props, data) => {
      const artifactId = data ?? artifactIdFromTab(props.instance ?? "");
      if (!artifactId) return;
      layout.OpenPanel("main", {
        sessionId: props.sessionId,
        instance: artifactTabId(artifactId),
        mode: "select",
      });
    },
  });
});
