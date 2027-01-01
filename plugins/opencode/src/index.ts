import { readFile } from "node:fs/promises";
import { Plugin, type Skill } from "@opencode/plugin";
import { ArtiflowAuth, openBrowser } from "@artiflow/plugin-core/auth";
import { viewerUrl } from "@artiflow/plugin-core/core";
import { Associated } from "./associated-rpc.ts";
import { createAssociationOpener } from "./association-open.ts";
import { Associations, type AssociationEvent } from "@artiflow/plugin-core/associations";
import { configUrl, optionalInstanceUrl, type UrlSources } from "./instance.ts";
import { howtoAnswer, howtoDescription } from "./howto.ts";
import { setupCommand, setupRequiredMessage } from "./setup-command.ts";
import { skillFilePath } from "./skill-files.ts";
import { toolDefinitions } from "./tool-definitions.ts";
import { createViewerRpc } from "./viewer-rpc.ts";
import { executeArtifactTool } from "@artiflow/plugin-core/tools";

export default Plugin.define({
  id: "artiflow",
  async setup(ctx) {
    const sources: UrlSources = {
      options: ctx.options,
      env: process.env.ARTIFLOW_URL,
      storage: { get: (key) => ctx.storage.get(key) },
    };
    const base = await optionalInstanceUrl(sources);
    const commands = await ctx.command.transform((editor) => {
      editor.add(
        setupCommand(
          {
            get: (key) => ctx.storage.get(key),
            set: (key, value) => ctx.storage.set(key, value),
          },
          async ({ sessionID, text }) => {
            await ctx.session.synthetic({ sessionID, text, description: "Artiflow setup" });
          },
        ),
      );
    });
    if (base === null) {
      const opener = createAssociationOpener({
        emitEvent: async () => {},
        openExternal: async () => {},
        viewerUrl: () => "",
      });
      const bootstrap = await ctx.rpc.register(Associated, {
        "viewer.consent": async () => ({ error: setupRequiredMessage }),
        "viewer.embedUrl": async () => ({ error: "unavailable" as const, message: setupRequiredMessage }),
        "viewer.metadata": async () => ({ error: "unavailable" as const }),
        "viewer.attached": async (input) => opener.attached(input),
        "viewer.opened": async (input) => opener.confirm(input),
        "associated.list": async () => [],
        "config.url": () => configUrl(sources),
      });
      return async () => {
        opener.dispose();
        await commands.dispose();
        await bootstrap.dispose();
      };
    }
    const auth = new ArtiflowAuth(base, {
      get: (key) => ctx.storage.get(key),
      set: (key, value) => ctx.storage.set(key, value),
    });
    const viewer = createViewerRpc({ base, auth });
    let emitWritten: (event: AssociationEvent, requestId?: string) => Promise<void> = async () => {};
    const opener = createAssociationOpener({
      emitEvent: (event, requestId) => emitWritten(event, requestId),
      openExternal: (url) => openBrowser(url),
      viewerUrl: (artifactId) => viewerUrl(base, artifactId),
    });
    const associations: Associations = new Associations(
      {
        get: (key) => ctx.storage.get(key),
        set: (key, value) =>
          ctx.storage.set(
            key,
            value.map((entry) => ({ ...entry })),
          ),
      },
      (event, method) => {
        void opener(event, method).catch(() => {});
        return Promise.resolve();
      },
    );
    const registration = await ctx.rpc.register(Associated, {
      "viewer.consent": () => auth.consent(),
      "viewer.embedUrl": (input) => viewer.embedUrl(input),
      "viewer.metadata": (input) => viewer.metadata(input),
      "viewer.attached": async (input) => opener.attached(input),
      "viewer.opened": async (input) => opener.confirm(input),
      "associated.list": ({ sessionID }) => associations.list(sessionID),
      "config.url": () => configUrl(sources),
    });
    emitWritten = (event, requestId) =>
      registration.events.emit("written", requestId ? { ...event, requestId } : event);
    const skills = await Promise.all(
      ["creating-artifacts", "designing-artifacts", "using-artiflow", "opencode-large-artifacts"].map(async (name) => {
        const path = skillFilePath(import.meta.url, name);
        const content = await readFile(path, "utf8");
        return {
          id: `artiflow:${name}` as Skill.Info["id"],
          name: name as Skill.Info["name"],
          description: content.match(/^description: (.+)$/m)?.[1],
          path: path as Skill.Info["path"],
          content,
        };
      }),
    );
    const registeredSkills = await ctx.skill.transform((editor) => {
      for (const skill of skills) editor.add(skill);
    });
    const registeredTools = await ctx.tool.transform((editor) => {
      editor.namespace({ name: "artiflow", description: "Artiflow instance tools and viewer links" });
      const string = { type: "string" };
      const nativeTools = [...toolDefinitions.map((definition) => definition.name), "howto", "viewer_url"];
      editor.add({
        name: "howto",
        description: howtoDescription,
        options: { namespace: "artiflow" },
        input: { type: "object", properties: { topic: { ...string, minLength: 1, maxLength: 64 } }, required: [] },
        async execute(input) {
          return howtoAnswer((input as { topic?: string }).topic, nativeTools);
        },
      });
      for (const definition of toolDefinitions)
        editor.add({
          name: definition.name,
          description: definition.description,
          options: { namespace: "artiflow" },
          input: { type: "object", properties: definition.properties, required: definition.required },
          async execute(input, context) {
            return executeArtifactTool(definition.name, input, context, auth, associations);
          },
        });
      editor.add({
        name: "viewer_url",
        description: "Return the Artiflow viewer URL for an artifactId; no network or authentication.",
        options: { namespace: "artiflow" },
        input: { type: "object", properties: { artifactId: string }, required: ["artifactId"] },
        async execute(input) {
          return { content: viewerUrl(base, (input as { artifactId: string }).artifactId) };
        },
      });
    });
    return async () => {
      opener.dispose();
      await registeredTools.dispose();
      await registeredSkills.dispose();
      await commands.dispose();
      await registration.dispose();
    };
  },
});
