import { useEffect, useId, useRef, useState } from "react";

import { AgentLogo, type AgentMarkName } from "@/components/ui/agent-logo.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Dialog, DialogContent, DialogHead, DialogTitle } from "@/components/ui/dialog.tsx";
import { Icon } from "@/components/ui/icon.tsx";
import { useToast } from "@/components/ui/toast.tsx";
import { cn } from "@/lib/utils.ts";

const OPEN_EVENT = "artiflow:connect";

export function openConnect(): void {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

export function onOpenConnect(listener: () => void): () => void {
  window.addEventListener(OPEN_EVENT, listener);
  return () => window.removeEventListener(OPEN_EVENT, listener);
}

export function mcpUrl(): string {
  return `${window.location.origin}/mcp`;
}

export function setupPrompt(): string {
  return `Connect artiflow for me. Add the MCP server at ${mcpUrl()}, open the sign-in page when it asks, then publish a short page called “Hello from my agent”.`;
}

const TRY_PROMPT = "Publish a page called “Hello” on artiflow with one paragraph about what this server is for.";

type Method = {
  kind: "plugin" | "mcp";
  label: "Plugin" | "MCP server";
  recommended?: boolean;
  lead: string;
  blocks: { where: string; code: (origin: string, url: string) => string }[];
  after?: { text: string; code?: string };
  signIn: string;
};

type Product = {
  name: string;
  mark?: AgentMarkName;
  letters?: string;
  methods: Method[];
};

const PRODUCTS: Product[] = [
  {
    name: "OpenCode",
    mark: "opencode",
    methods: [
      {
        kind: "plugin",
        label: "Plugin",
        recommended: true,
        lead: "Install the Artiflow plugin. It adds native tools, skills and an Artifacts panel in OpenCode Desktop, with no MCP setup. It needs OpenCode 2.6.6 or later.",
        blocks: [
          { where: "Terminal", code: () => "opencode plugin add artiflow-opencode-plugin" },
          { where: "Inside OpenCode", code: (origin) => `/artiflow-setup ${origin}` },
        ],
        after: { text: "Reload the server when OpenCode asks. Run /artiflow to open your library." },
        signIn: "The first Artiflow tool call opens this browser to approve access.",
      },
      {
        kind: "mcp",
        label: "MCP server",
        lead: "Add a remote MCP server with one command instead of the plugin.",
        blocks: [
          {
            where: "Terminal",
            code: (_origin, url) => `opencode mcp add artiflow --url ${url} --global`,
          },
        ],
        after: { text: "Then sign in once:", code: "opencode mcp auth artiflow" },
        signIn: "The auth command opens this browser to approve access.",
      },
    ],
  },
  {
    name: "OpenWork",
    mark: "openwork",
    methods: [
      {
        kind: "plugin",
        label: "Plugin",
        recommended: true,
        lead: "OpenWork runs OpenCode plugins, so it uses the same Artiflow plugin. Install version 0.6.0: newer versions do not support OpenWork yet.",
        blocks: [
          { where: "Terminal", code: () => "opencode plugin add artiflow-opencode-plugin@0.6.0" },
          { where: "Inside OpenWork", code: (origin) => `/artiflow-setup ${origin}` },
        ],
        after: { text: "Restart OpenWork so it loads the plugin with your instance." },
        signIn: "The first Artiflow tool call opens this browser to approve access.",
      },
      {
        kind: "mcp",
        label: "MCP server",
        lead: "Add a remote server to the OpenWork engine config, then restart OpenWork.",
        blocks: [
          {
            where: "opencode.jsonc",
            code: (_origin, url) =>
              `{\n  "mcp": {\n    "servers": {\n      "artiflow": { "type": "remote", "url": "${url}" }\n    }\n  }\n}`,
          },
        ],
        signIn: "OpenWork opens this browser the first time a tool needs access.",
      },
    ],
  },
  {
    name: "Claude Code",
    mark: "claude",
    methods: [
      {
        kind: "mcp",
        label: "MCP server",
        lead: "One command in your terminal.",
        blocks: [
          {
            where: "Terminal",
            code: (_origin, url) => `claude mcp add --transport http artiflow ${url}`,
          },
        ],
        signIn: "Run /mcp inside Claude Code and follow the sign-in prompt.",
      },
    ],
  },
  {
    name: "Codex",
    mark: "codex",
    methods: [
      {
        kind: "mcp",
        label: "MCP server",
        lead: "Add the server to your Codex config, then sign in once.",
        blocks: [
          {
            where: "~/.codex/config.toml",
            code: (_origin, url) => `[mcp_servers.artiflow]\nurl = "${url}"`,
          },
        ],
        after: { text: "Then sign in once from your terminal:", code: "codex mcp login artiflow" },
        signIn: "The login command opens this browser to approve access.",
      },
    ],
  },
  {
    name: "Cursor",
    mark: "cursor",
    methods: [
      {
        kind: "mcp",
        label: "MCP server",
        lead: "Add the server to your Cursor config.",
        blocks: [
          {
            where: "~/.cursor/mcp.json",
            code: (_origin, url) => `{\n  "mcpServers": {\n    "artiflow": { "url": "${url}" }\n  }\n}`,
          },
        ],
        signIn: "Cursor opens this browser the first time a tool needs access.",
      },
    ],
  },
  {
    name: "VS Code",
    mark: "vscode",
    methods: [
      {
        kind: "mcp",
        label: "MCP server",
        lead: "Add the server to your MCP configuration for GitHub Copilot.",
        blocks: [
          {
            where: "MCP: Open User Configuration",
            code: (_origin, url) => `{\n  "servers": {\n    "artiflow": { "type": "http", "url": "${url}" }\n  }\n}`,
          },
        ],
        signIn: "VS Code opens this browser the first time it connects.",
      },
    ],
  },
  {
    name: "Gemini CLI",
    mark: "gemini",
    methods: [
      {
        kind: "mcp",
        label: "MCP server",
        lead: "One command in your terminal.",
        blocks: [
          {
            where: "Terminal",
            code: (_origin, url) => `gemini mcp add --transport http artiflow ${url}`,
          },
        ],
        after: { text: "Then sign in once inside Gemini CLI:", code: "/mcp auth artiflow" },
        signIn: "The auth command opens this browser to approve access.",
      },
    ],
  },
  {
    name: "Windsurf",
    mark: "windsurf",
    methods: [
      {
        kind: "mcp",
        label: "MCP server",
        lead: "Add the server to your Windsurf MCP config, then refresh the server list in Cascade.",
        blocks: [
          {
            where: "~/.codeium/windsurf/mcp_config.json",
            code: (_origin, url) => `{\n  "mcpServers": {\n    "artiflow": { "serverUrl": "${url}" }\n  }\n}`,
          },
        ],
        signIn: "Windsurf opens this browser the first time a tool needs access.",
      },
    ],
  },
  {
    name: "Zed",
    mark: "zed",
    methods: [
      {
        kind: "mcp",
        label: "MCP server",
        lead: "Add a context server to your Zed settings.",
        blocks: [
          {
            where: "settings.json",
            code: (_origin, url) => `{\n  "context_servers": {\n    "artiflow": { "url": "${url}" }\n  }\n}`,
          },
        ],
        signIn: "Zed asks you to sign in and opens this browser to approve access.",
      },
    ],
  },
  {
    name: "Kiro",
    mark: "kiro",
    methods: [
      {
        kind: "mcp",
        label: "MCP server",
        lead: "Add the server to your Kiro MCP config.",
        blocks: [
          {
            where: "~/.kiro/settings/mcp.json",
            code: (_origin, url) => `{\n  "mcpServers": {\n    "artiflow": { "url": "${url}" }\n  }\n}`,
          },
        ],
        signIn: "Kiro opens this browser the first time it connects.",
      },
    ],
  },
  {
    name: "Amp",
    mark: "amp",
    methods: [
      {
        kind: "mcp",
        label: "MCP server",
        lead: "One command in your terminal.",
        blocks: [{ where: "Terminal", code: (_origin, url) => `amp mcp add artiflow ${url}` }],
        signIn: "Amp opens this browser to approve access the next time it starts.",
      },
    ],
  },
  {
    name: "Warp",
    mark: "warp",
    methods: [
      {
        kind: "mcp",
        label: "MCP server",
        lead: "In Settings, open Agents, then MCP servers, choose Add and paste this.",
        blocks: [
          {
            where: "Settings › Agents › MCP servers",
            code: (_origin, url) => `{\n  "artiflow": { "url": "${url}" }\n}`,
          },
        ],
        signIn: "Starting the server opens this browser to approve access.",
      },
    ],
  },
  {
    name: "Cline",
    mark: "cline",
    methods: [
      {
        kind: "mcp",
        label: "MCP server",
        lead: "Add the server to your Cline MCP settings.",
        blocks: [
          {
            where: "cline_mcp_settings.json",
            code: (_origin, url) =>
              `{\n  "mcpServers": {\n    "artiflow": { "type": "streamableHttp", "url": "${url}" }\n  }\n}`,
          },
        ],
        signIn: "Choose Authorize OAuth for the server and approve access in this browser.",
      },
    ],
  },
  {
    name: "Claude",
    mark: "claude",
    methods: [
      {
        kind: "mcp",
        label: "MCP server",
        lead: "Add a custom connector in Claude on the web or in Claude Desktop. Your instance must be reachable from the internet over HTTPS.",
        blocks: [
          {
            where: "Customize › Connectors › Add custom connector",
            code: (_origin, url) => `Name         artiflow\nServer URL   ${url}`,
          },
        ],
        signIn: "Choose Connect on the connector and approve access in this browser.",
      },
    ],
  },
  {
    name: "ChatGPT",
    mark: "openai",
    methods: [
      {
        kind: "mcp",
        label: "MCP server",
        lead: "Add a custom MCP server in ChatGPT. Your instance must be reachable from the internet over HTTPS.",
        blocks: [
          {
            where: "Plugins › Add custom MCP server",
            code: (_origin, url) => `Name             artiflow\nServer URL       ${url}\nAuthentication   OAuth`,
          },
        ],
        signIn: "ChatGPT opens this browser to approve access when you create the connector.",
      },
    ],
  },
  {
    name: "Other client",
    letters: "···",
    methods: [
      {
        kind: "mcp",
        label: "MCP server",
        lead: "Any MCP client with Streamable HTTP and OAuth.",
        blocks: [
          {
            where: "Settings",
            code: (_origin, url) => `Server URL   ${url}\nAuth         OAuth 2.1, approved in this browser`,
          },
        ],
        signIn: "The client opens this browser the first time it needs access.",
      },
    ],
  },
];

const PLUGIN_STEPS = ["Install plugin", "Approve", "Try it"] as const;
const MCP_STEPS = ["Add server", "Approve", "Try it"] as const;

export default function ConnectDialog({
  open,
  onClose,
  artifactCount,
}: {
  open: boolean;
  onClose: () => void;
  artifactCount?: number;
}) {
  const [clientIndex, setClientIndex] = useState(0);
  const [methodIndex, setMethodIndex] = useState(0);
  const [step, setStep] = useState(0);
  const [baseline, setBaseline] = useState<number | null>(null);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const methodTabs = useRef<(HTMLButtonElement | null)[]>([]);
  const id = useId();
  const { toast } = useToast();
  const client = PRODUCTS[clientIndex]!;
  const method = client.methods[methodIndex] ?? client.methods[0]!;
  const steps = method.kind === "plugin" ? PLUGIN_STEPS : MCP_STEPS;
  const origin = window.location.origin;
  const url = mcpUrl();
  const arrived = baseline !== null && artifactCount !== undefined && artifactCount > baseline;

  useEffect(() => {
    if (step === 2 && baseline === null && artifactCount !== undefined) setBaseline(artifactCount);
  }, [step, baseline, artifactCount]);

  const copy = async (value: string, message = "Copied") => {
    try {
      await navigator.clipboard.writeText(value);
      toast(message);
    } catch {
      toast("Couldn't copy. Select the text and copy it manually.");
    }
  };

  const selectProduct = (index: number) => {
    setClientIndex(index);
    setMethodIndex(0);
    setStep(0);
  };

  const selectMethod = (index: number) => {
    setMethodIndex(index);
    setStep(0);
  };

  const dismiss = () => {
    setStep(0);
    setBaseline(null);
    onClose();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) dismiss();
      }}
    >
      <DialogContent
        aria-describedby={`${id}-lead`}
        className="top-[9dvh] h-[min(620px,82dvh)] max-w-[860px] flex-row max-sm:h-[88dvh] max-sm:flex-col"
      >
        <div className="flex w-[232px] flex-none flex-col gap-3.5 border-r border-line bg-[var(--side-bg)] px-3 py-5 max-sm:w-full max-sm:gap-2 max-sm:border-r-0 max-sm:border-b max-sm:py-3.5">
          <div className="grid gap-0.5 px-2">
            <DialogTitle className="p-0 text-[16px] font-semibold tracking-[-0.02em]">Connect an agent</DialogTitle>
            <span className="text-[12.5px] text-fg-subtle max-sm:hidden">Pick where it runs</span>
          </div>
          <div
            role="tablist"
            aria-label="Agent"
            aria-orientation="vertical"
            className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto max-sm:flex-none max-sm:flex-row max-sm:overflow-x-auto max-sm:overflow-y-hidden"
          >
            {PRODUCTS.map((option, index) => (
              <button
                key={option.name}
                ref={(node) => {
                  tabs.current[index] = node;
                }}
                type="button"
                role="tab"
                id={`${id}-tab-${index}`}
                aria-selected={clientIndex === index}
                aria-controls={`${id}-panel`}
                tabIndex={clientIndex === index ? 0 : -1}
                className={cn(
                  "flex h-9 flex-none cursor-pointer items-center gap-2.5 rounded-[10px] px-2 text-left text-[13.5px] text-fg transition-colors duration-120",
                  clientIndex === index ? "bg-hover font-medium" : "hover:bg-hover",
                )}
                onClick={() => selectProduct(index)}
                onKeyDown={(event) => {
                  const last = PRODUCTS.length - 1;
                  let next: number;
                  if (event.key === "ArrowDown" || event.key === "ArrowRight") next = index === last ? 0 : index + 1;
                  else if (event.key === "ArrowUp" || event.key === "ArrowLeft") next = index === 0 ? last : index - 1;
                  else if (event.key === "Home") next = 0;
                  else if (event.key === "End") next = last;
                  else return;
                  event.preventDefault();
                  selectProduct(next);
                  tabs.current[next]?.focus();
                }}
              >
                <AgentLogo mark={option.mark} letters={option.letters} />
                <span className="pr-1">{option.name}</span>
              </button>
            ))}
          </div>
          <span className="px-2 text-[12px] text-fg-subtle max-sm:hidden">
            Any client that speaks MCP over HTTP works.
          </span>
        </div>

        <div
          id={`${id}-panel`}
          role="tabpanel"
          aria-labelledby={`${id}-tab-${clientIndex}`}
          className="relative flex min-h-0 min-w-0 flex-1 flex-col"
        >
          <DialogHead />
          <ol aria-label="Steps" className="flex items-center gap-2.5 px-6 pt-[18px] pr-14 max-sm:px-4 max-sm:pr-12">
            {steps.map((label, index) => (
              <li
                key={label}
                aria-current={index === step ? "step" : undefined}
                className={cn(
                  "flex items-center gap-2 text-[13px] whitespace-nowrap",
                  index === step ? "font-medium text-fg" : "text-fg-subtle",
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "grid size-[22px] place-items-center rounded-full border font-mono text-[11.5px]",
                    index === step ? "border-fg bg-fg text-bg" : index < step ? "border-fg text-fg" : "border-line",
                  )}
                >
                  {index < step ? <Icon name="check" className="size-3" /> : index + 1}
                </span>
                <span className={index === step ? undefined : "max-sm:sr-only"}>{label}</span>
                {index < steps.length - 1 ? <span aria-hidden="true" className="h-px w-5 bg-line" /> : null}
              </li>
            ))}
          </ol>

          {client.methods.length > 1 ? (
            <div
              role="radiogroup"
              aria-label="Connection method"
              className="mx-6 mt-3 inline-flex items-center gap-0.5 self-start rounded-lg border border-line bg-surface p-0.5 max-sm:mx-4"
            >
              {client.methods.map((option, index) => (
                <button
                  key={option.kind}
                  ref={(node) => {
                    methodTabs.current[index] = node;
                  }}
                  type="button"
                  role="radio"
                  aria-checked={methodIndex === index}
                  tabIndex={methodIndex === index ? 0 : -1}
                  className={cn(
                    "flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-[12.5px] transition-colors duration-120",
                    methodIndex === index ? "bg-bg font-medium text-fg shadow-sm" : "text-fg-muted hover:text-fg",
                  )}
                  onClick={() => selectMethod(index)}
                  onKeyDown={(event) => {
                    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                    event.preventDefault();
                    const next = index === 0 ? 1 : 0;
                    selectMethod(next);
                    methodTabs.current[next]?.focus();
                  }}
                >
                  {option.label}
                  {option.recommended ? (
                    <span className="rounded-full bg-surface-2 px-1.5 py-px text-[10px] font-medium text-fg-subtle">
                      Recommended
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
          ) : null}

          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-8 pt-7 pb-6 max-sm:px-4 max-sm:pt-5">
            {step === 0 ? (
              <>
                <div className="grid gap-1.5">
                  <h3 className="text-[22px] font-semibold tracking-[-0.03em]">Add artiflow to {client.name}</h3>
                  <p id={`${id}-lead`} className="text-fg-muted">
                    {method.lead}
                  </p>
                </div>
                {method.blocks.map((block, index) => {
                  const code = block.code(origin, url);
                  return (
                    <div key={`${block.where}-${index}`} className="overflow-hidden rounded-[10px] border border-line">
                      <div className="flex items-center justify-between gap-3 border-b border-line bg-surface py-2 pr-2 pl-3">
                        <span className="flex min-w-0 items-center gap-2">
                          {method.blocks.length > 1 ? (
                            <span
                              aria-hidden="true"
                              className="grid size-[18px] flex-none place-items-center rounded-full bg-surface-2 font-mono text-[10.5px] text-fg-subtle"
                            >
                              {index + 1}
                            </span>
                          ) : null}
                          <span className="truncate font-mono text-[12px] text-fg-subtle">{block.where}</span>
                        </span>
                        <Button size="sm" variant="primary" onClick={() => void copy(code)}>
                          Copy
                        </Button>
                      </div>
                      <pre
                        className={cn(
                          "m-0 overflow-x-auto px-4 py-3.5 font-mono text-[12.5px] leading-[1.65] text-fg select-text",
                          code.includes("\n") && "whitespace-pre-wrap",
                        )}
                      >
                        {code}
                      </pre>
                    </div>
                  );
                })}
                {method.after ? (
                  <p className="text-fg-muted">
                    {method.after.text}
                    {method.after.code ? (
                      <>
                        {" "}
                        <code className="rounded-xs bg-surface px-1.5 py-px font-mono text-[12.5px] text-fg">
                          {method.after.code}
                        </code>
                      </>
                    ) : null}
                  </p>
                ) : null}
              </>
            ) : null}

            {step === 1 ? (
              <>
                <div className="grid gap-1.5">
                  <h3 className="text-[22px] font-semibold tracking-[-0.03em]">Sign in and approve</h3>
                  <p id={`${id}-lead`} className="text-fg-muted">
                    {client.name} opens this browser the first time it needs artiflow. Nothing is shared until you
                    choose.
                  </p>
                </div>
                <figure className="m-0 grid gap-3 rounded-lg border border-line bg-bg p-[18px]">
                  <figcaption className="sr-only">What the approval screen looks like</figcaption>
                  <b className="font-semibold tracking-[-0.02em]">{client.name} wants to use your artiflow account</b>
                  <span className="text-[13.5px] text-fg-muted">
                    It will be able to read and create the artifacts you own. You can deny it.
                  </span>
                  <div aria-hidden="true" className="flex gap-2">
                    <span className="inline-flex h-[34px] items-center rounded-md border border-line-strong px-3.5 font-medium">
                      Deny
                    </span>
                    <span className="inline-flex h-[34px] items-center rounded-md bg-fg px-3.5 font-medium text-bg">
                      Approve
                    </span>
                  </div>
                </figure>
                <p className="text-fg-muted">{method.signIn}</p>
              </>
            ) : null}

            {step === 2 ? (
              <>
                <div className="grid gap-1.5">
                  <h3 className="text-[22px] font-semibold tracking-[-0.03em]">Ask for something</h3>
                  <p id={`${id}-lead`} className="text-fg-muted">
                    Paste this to {client.name}. The result shows up in your library.
                  </p>
                </div>
                <div className="grid gap-3 rounded-[10px] border border-line px-4 py-3.5">
                  <span className="font-mono text-[12.5px] leading-[1.6] text-fg select-text">{TRY_PROMPT}</span>
                  <Button size="sm" className="justify-self-start" onClick={() => void copy(TRY_PROMPT)}>
                    <Icon name="copy" className="size-[13px]" />
                    Copy prompt
                  </Button>
                </div>
                {artifactCount !== undefined ? (
                  <p role="status" className="flex items-center gap-2.5 text-[13.5px] text-fg-muted">
                    {arrived ? (
                      <>
                        <Icon name="check" className="size-4 text-accent-text" />
                        It arrived. You'll find it in your library.
                      </>
                    ) : (
                      <>
                        <span aria-hidden="true" className="size-2 rounded-full bg-accent" />
                        Waiting for the first artifact. This page updates when it arrives.
                      </>
                    )}
                  </p>
                ) : null}
              </>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center justify-between gap-2.5 border-t border-line px-6 py-4 max-sm:px-4">
            <Button className={step === 0 ? "invisible" : undefined} onClick={() => setStep(step - 1)}>
              Back
            </Button>
            <Button variant="primary" onClick={() => (step === steps.length - 1 ? dismiss() : setStep(step + 1))}>
              {step === steps.length - 1 ? "Done" : "Next"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
