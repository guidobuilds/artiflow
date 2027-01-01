import plugin from "@opencode/plugin";
import ui from "@opencode/ui";
import { artifactIdFromTab, artifactTabId } from "../gui-display.ts";
import { ConsentFlow } from "../gui-auth.ts";
import { guiConfigReader, libraryUrl, matchingSession } from "../gui-core.ts";
import { artifactIcon } from "../gui-tab-model.ts";
import { renderArtifactView } from "./artifact-view.ts";
import { embedBaseAllowed } from "./embed-base.ts";
import { renderIndexView } from "./index-view.ts";
import { Presence } from "./presence.ts";
import { createPanelRpc } from "./rpc.ts";
import { SessionPanels } from "./session-panels.ts";
import { renderSettingsView, settingsPage } from "./settings-view.ts";
import { ViewerEmbeds } from "./viewer-embeds.ts";
import type { ViewerEmbedSnapshot } from "./viewer-embed.ts";
import { createWrittenHandler } from "./written.ts";

const IDLE_EMBED: ViewerEmbedSnapshot = { phase: "idle", message: "", embed: undefined };

export default plugin.defineWindow((ctx) => {
  const server = ctx.GetService("Server");
  const sessions = ctx.GetService("Sessions");
  const layout = ctx.GetService("Layout");
  const system = ctx.GetService("System");
  const toast = ctx.GetService("Toast");
  const store = ctx.GetService("Store");
  const embedService = ctx.GetService("Embeds");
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
  const canEmbed = () => embedService.Available() && embedBaseAllowed(configReader.current().base);
  const clientId = `panel-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  let embedWidth = 800;
  let embedHeight = 600;

  const embeds = new ViewerEmbeds({
    host: {
      create: (url) => embedService.CreateAsync({ url, width: embedWidth, height: embedHeight }),
      navigate: (id, url) => embedService.Navigate(id, url),
      reload: (id) => embedService.Reload(id),
      close: (id) => embedService.Close(id),
      state: (id) => embedService.State(id),
      eval: (id, js) => embedService.EvalAsync(id, js),
    },
    directory: (sessionId) => directories.get(sessionId) ?? "",
    embedUrl: (directory, artifactId) => rpc.embedUrl(directory, artifactId),
    metadata: (directory, artifactId) => rpc.metadata(directory, artifactId),
    openExternal: (url) => system.OpenExternal(url),
    wait: (seconds) => task.wait(seconds),
    now: () => Date.now(),
    changed: () => state.Fire(),
  });

  const embedChanged = embedService.Changed.Connect((id) => {
    if (task.signal.aborted) return;
    embeds.changed(id);
  });

  const presence = new Presence({
    attached: (directory, attached) => rpc.attached(directory, { attached, clientId }),
    wait: (seconds) => task.wait(seconds),
    now: () => Date.now(),
    canEmbed,
  });

  const consent = new ConsentFlow(
    async () => {
      const directory = sessions.Routed()?.directory ?? lastDirectory;
      if (!directory) throw new Error("No session is open");
      return rpc.consent(directory);
    },
    async () => {
      await embeds.reopenLogin();
      if (!task.signal.aborted) state.Fire();
    },
    () => {
      if (!task.signal.aborted) state.Fire();
    },
  );

  let shown: { sessionId: string; instance: string } | undefined;
  const noteShown = (props: { sessionId: string; instance?: string }) => {
    shown = { sessionId: props.sessionId, instance: props.instance ?? "" };
  };
  const startViewer = (props: { sessionId: string; instance?: string; width: number; height: number }) => {
    const base = configReader.current().base;
    const instance = props.instance ?? "";
    if (task.signal.aborted || !base || !canEmbed() || !artifactIdFromTab(instance)) return;
    if (props.width > 0) embedWidth = props.width;
    if (props.height > 0) embedHeight = props.height;
    const embed = embeds.get(props.sessionId, instance, base);
    if (embed.snapshot().phase === "idle") void embed.open();
  };
  let visibleEmbed: { sessionId: string; instance: string } | undefined;
  const setVisibleEmbed = (next: { sessionId: string; instance: string } | undefined) => {
    if (visibleEmbed && (visibleEmbed.sessionId !== next?.sessionId || visibleEmbed.instance !== next?.instance)) {
      embeds.setVisible(visibleEmbed.sessionId, visibleEmbed.instance, false);
      visibleEmbed = undefined;
    }
    if (next && (visibleEmbed?.sessionId !== next.sessionId || visibleEmbed?.instance !== next.instance)) {
      embeds.setVisible(next.sessionId, next.instance, true);
      visibleEmbed = next;
    }
  };
  const pollShown = () => {
    const routed = sessions.Routed();
    const instance = shown?.instance;
    const active =
      routed?.serverId === "local" &&
      shown?.sessionId === routed.id &&
      instance !== undefined &&
      artifactIdFromTab(instance) !== undefined &&
      canEmbed() &&
      layout.PanelState(`${ctx.id}:${instance}`, routed.id) === "visible";
    const embed = active ? embeds.peek(routed.id, instance) : undefined;
    if (!active || !embed) {
      setVisibleEmbed(undefined);
      return;
    }
    setVisibleEmbed({ sessionId: routed.id, instance });
    void embed.poll().catch(() => {});
  };
  const pollTimer = setInterval(() => {
    try {
      pollShown();
    } catch {
      setVisibleEmbed(undefined);
    }
  }, 500);

  const knownSessions = new Map<string, { id: string; serverId: string; directory: string }>();
  const refreshSession = (session: { id: string; directory: string }) => {
    directories.set(session.id, session.directory);
    presence.use(session.directory);
    void panels.refresh(session.id);
  };
  const refreshProps = (props: { sessionId: string; directory: string }) => {
    const session = { id: props.sessionId, serverId: "local", directory: props.directory };
    knownSessions.set(session.id, session);
    refreshSession(session);
  };
  const handleWritten = createWrittenHandler({
    session: (sessionID) => matchingSession(sessions.List({ server: "local" }), sessionID),
    routed: (sessionID) => sessions.Routed()?.id === sessionID,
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
    canEmbed,
    reloadViewer: (session, artifactId) => embeds.reload(session.id, artifactTabId(artifactId)),
    ready: (session, artifactId) => {
      const instance = artifactTabId(artifactId);
      if (shown?.sessionId !== session.id || shown.instance !== instance) return false;
      const snapshot = embeds.peek(session.id, instance)?.snapshot();
      if (!snapshot) return false;
      return (
        snapshot.embed !== undefined ||
        snapshot.phase === "opening" ||
        snapshot.phase === "loading" ||
        snapshot.phase === "ready"
      );
    },
    wait: (seconds) => task.wait(seconds),
    now: () => Date.now(),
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
    presence.use(session.directory);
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
        task.defer(() => noteShown(props));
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
        const base = configReader.current().base;
        const embedding = canEmbed();
        const instance = props.instance ?? "";
        const snapshot: ViewerEmbedSnapshot | undefined =
          embedding && base ? (embeds.peek(props.sessionId, instance)?.snapshot() ?? IDLE_EMBED) : undefined;
        if (embedding) task.defer(() => startViewer(props));
        const consentSnapshot = consent.snapshot();
        return renderArtifactView({
          ui,
          artifactId,
          entry,
          config: configReader.current(),
          now,
          onOpen: (url) => system.OpenExternal(url),
          onReload: () => refreshProps(props),
          ...(snapshot
            ? {
                embed: {
                  snapshot,
                  consent: consentSnapshot.status,
                  consentError: consentSnapshot.message,
                  onReload: () => embeds.reload(props.sessionId, instance),
                  onSignIn: () => {
                    void consent.signIn();
                  },
                  onCancel: () => consent.cancel(),
                },
              }
            : {}),
        });
      });
    },
    onFocus: (props) => {
      refreshProps(props);
      noteShown(props);
      startViewer(props);
    },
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
      if (!props.instance) return;
      panels.close(props.sessionId, props.instance);
      embeds.close(props.sessionId, props.instance);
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

  const cleanup = () => {
    clearInterval(pollTimer);
    embedChanged.Disconnect();
    embeds.closeAll();
    presence.dispose();
    consent.dispose();
  };
  if (task.signal.aborted) cleanup();
  else task.signal.addEventListener("abort", cleanup, { once: true });
});
