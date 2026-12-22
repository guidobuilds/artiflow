import { useEffect, useRef, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DEFAULT_SHARE_ROLE, isShareRole, type ShareRole } from "@artiflow/contracts/shares";
import { rendersDoc, rendersScene } from "@artiflow/domain/kinds";
import type { DocState } from "@artiflow/domain/doc";

import {
  createLink,
  createShare,
  listLinks,
  listShares,
  patchLink,
  revokeLink,
  revokeShare,
  rotateLink,
  setLinkShowComments,
  shareEmailLooksValid,
  updateShareRole,
  type CreateLinkInput,
  type LinkPatch,
  type ManageResult,
  type PublicLinkRow,
  type ShareGrant,
} from "../lib/auth-client.ts";
import { listRevisions } from "../revisions/revisions-api.ts";
import { getDocument, isDocDocument } from "../lib/editor-api.ts";
import { listDocHistory, snapshotDocPinnedVersion } from "../doc/doc-api.ts";
import { DOC_CURRENT_VERSION, docPinOptionsOf } from "../doc/doc-pin-options.ts";
import { forgetRevealedLinkUrl, rememberRevealedLinkUrl, revealedLinkUrlOf } from "./share-link-memory.ts";
import { listTabs } from "../lib/tabs-api.ts";
import { tabFromSearch } from "../lib/viewer-tabs.ts";
import { ArtifactPopover, ArtifactWindowButton } from "../components/chrome/artifact-popover.tsx";
import { Avatar, UserAvatar } from "../components/ui/avatar.tsx";
import { DISMISS_LEVEL } from "../components/ui/dismiss-stack.ts";
import { Dialog, DialogContent, DialogHead, DialogSection, DialogTitle } from "../components/ui/dialog.tsx";
import { Icon } from "../components/ui/icon.tsx";
import { Select, type SelectOption } from "../components/ui/select.tsx";
import { ToolbarButton } from "../components/ui/toolbar.tsx";
import { useToast } from "../components/ui/toast.tsx";
import { useDismissLayer } from "../components/ui/use-dismiss-layer.ts";
import { queryKeys } from "../query/keys.ts";
import { useSessionUser } from "../query/session.ts";
import { invalidateLinkList, invalidateShareList, shareRows } from "../query/shares.ts";
import { cn } from "../lib/utils.ts";

const dayOf = (iso: string): string => (/^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : "date unknown");

const textOfDocNode = (node: unknown): string => {
  if (typeof node !== "object" || node === null) return "";
  const value = node as { text?: unknown; content?: unknown };
  if (typeof value.text === "string") return value.text;
  if (!Array.isArray(value.content)) return "";
  return value.content.map(textOfDocNode).join(" ");
};

const documentLooksEmpty = (state: DocState): boolean => {
  const text = textOfDocNode(state.doc).replace(/\s+/g, " ").trim();
  return text.length === 0 || text === "Untitled document";
};

const ROLE_LABEL: Record<ShareRole, string> = {
  reader: "Can view",
  commenter: "Can comment",
  editor: "Can edit",
};
const ROLE_ENTRIES = Object.entries(ROLE_LABEL) as [ShareRole, string][];
const ROLE_OPTIONS: SelectOption<ShareRole>[] = ROLE_ENTRIES.map(([value, label]) => ({ value, label }));
const LINK_COPY_REASON = "Renew the link to copy it: the address is only shown once";

export type ShareFrame = "container" | "viewport";

const frameSizes = (frame: ShareFrame) =>
  frame === "container"
    ? {
        h: "@max-[681px]:h-11",
        minH: "@max-[681px]:min-h-11",
        square: "@max-[681px]:h-11 @max-[681px]:w-11 @max-[681px]:min-w-11",
      }
    : {
        h: "max-[681px]:h-11",
        minH: "max-[681px]:min-h-11",
        square: "max-[681px]:h-11 max-[681px]:w-11 max-[681px]:min-w-11",
      };

const NAMED_FOCUS = [
  "email",
  "copy-link",
  "create-link",
  "turn-off-link",
  "renew-link",
  "keep-it",
  "cancel-renew",
] as const;

type NamedFocus = (typeof NAMED_FOCUS)[number];

const isNamedFocus = (value: string): value is NamedFocus => (NAMED_FOCUS as readonly string[]).includes(value);

function InviteRow({
  email,
  setEmail,
  inputRef,
  role,
  setRole,
  busy,
  error,
  invite,
  frame,
  portalContainer,
}: {
  email: string;
  setEmail: (value: string) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
  role: ShareRole;
  setRole: (value: ShareRole) => void;
  busy: string | null;
  error: string | null;
  invite: (event: FormEvent) => void;
  frame: ShareFrame;
  portalContainer?: HTMLElement | null;
}) {
  const sizes = frameSizes(frame);
  const emailReady = shareEmailLooksValid(email);
  const sending = busy === "invite";
  const inviteReason = sending ? "One moment" : emailReady ? undefined : "Write an email first";
  return (
    <div>
      <form
        className={cn(
          "flex h-10 items-center gap-0.5 rounded-[9px] border border-line-strong bg-bg pr-1 pl-2.5 focus-within:border-accent",
          sizes.h,
        )}
        onSubmit={invite}
        noValidate
      >
        <input
          ref={inputRef}
          type="email"
          aria-label="Email"
          placeholder="Email"
          autoComplete="off"
          data-1p-ignore
          data-lpignore="true"
          data-form-type="other"
          className="h-full min-w-0 flex-1 border-0 bg-transparent px-0 text-[14px] text-fg outline-none placeholder:text-fg-muted"
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
          }}
        />
        <Select
          label="Role for the invitation"
          className="ml-1.5 h-8 w-[132px] shrink-0 border-0 bg-transparent ring-0 focus:bg-surface-3 focus-visible:bg-surface-3 focus-visible:ring-0 aria-expanded:bg-surface-3 enabled:hover:bg-surface-3 @max-[681px]:h-8 max-[681px]:h-8"
          value={role}
          options={ROLE_OPTIONS}
          busy={busy === "invite"}
          portalContainer={portalContainer}
          onChange={(next) => {
            if (isShareRole(next)) setRole(next);
          }}
        />
        <ToolbarButton
          label="Invite"
          icon="plus"
          size="md"
          className={cn("h-9 w-9", sizes.square)}
          disabledReason={inviteReason}
          onClick={(event) => {
            invite(event);
          }}
        />
      </form>
      {error === null ? null : (
        <p role="alert" className="mt-2 mb-0 text-[13px] text-danger-text">
          {error}
        </p>
      )}
    </div>
  );
}

export function ShareContent({
  artifactId,
  kind,
  currentTabId,
  frame = "container",
  portalContainer,
}: {
  artifactId: string;
  kind?: string;
  currentTabId?: string;
  frame?: ShareFrame;
  portalContainer?: HTMLElement | null;
}) {
  const sizes = frameSizes(frame);
  const commentsOffered = kind === undefined || !rendersScene(kind);
  const tabsOffered = kind === undefined || rendersDoc(kind);
  const toast = useToast();
  const client = useQueryClient();
  const owner = useSessionUser();
  const shareQuery = useQuery({
    queryKey: queryKeys.artifact.shares(artifactId),
    queryFn: () => listShares(artifactId),
  });
  const linkQuery = useQuery({ queryKey: queryKeys.artifact.links(artifactId), queryFn: () => listLinks(artifactId) });
  const revisionQuery = useQuery({
    queryKey: queryKeys.artifact.revisions(artifactId),
    queryFn: () => listRevisions(artifactId),
  });
  const tabsQuery = useQuery({
    queryKey: ["artifact-tabs", artifactId],
    queryFn: () => listTabs(artifactId),
    enabled: tabsOffered,
  });
  const revisions = revisionQuery.data?.ok === true ? revisionQuery.data.value : [];
  const documentQuery = useQuery({
    queryKey: queryKeys.artifact.document(artifactId),
    queryFn: () => getDocument(artifactId),
    staleTime: 0,
  });
  const historyQuery = useQuery({
    queryKey: queryKeys.artifact.docHistory(artifactId),
    queryFn: () => listDocHistory(artifactId),
    staleTime: 0,
  });
  const docDocument =
    documentQuery.data?.ok === true && isDocDocument(documentQuery.data.value) ? documentQuery.data.value : null;
  const doc = docDocument !== null;
  const docHistoryEntries = historyQuery.data?.ok === true ? historyQuery.data.entries : [];
  const docPinOptions = doc ? docPinOptionsOf(docHistoryEntries, dayOf) : [];
  const docEmpty = docDocument !== null && documentLooksEmpty(docDocument.doc);
  const listedTabs = tabsQuery.data?.ok === true ? tabsQuery.data.value.tabs : [];
  const knownTabs =
    listedTabs.length === 0
      ? [{ tabId: "main", name: "Main", position: 0, publishedSeq: 0, currentRevisionId: null }]
      : listedTabs.some((tab) => tab.tabId === "main")
        ? [...listedTabs].sort((left, right) => left.position - right.position || left.tabId.localeCompare(right.tabId))
        : [
            { tabId: "main", name: "Main", position: 0, publishedSeq: 0, currentRevisionId: null },
            ...listedTabs.map((tab) => ({ ...tab, position: tab.position + 1 })),
          ];
  const knownTabIds = knownTabs.map((tab) => tab.tabId);
  const tabNameOf = (tabId: string): string => {
    const found = knownTabs.find((tab) => tab.tabId === tabId);
    if (found !== undefined) return found.name.trim() === "" ? (tabId === "main" ? "Main" : tabId) : found.name;
    return tabId === "main" ? "Main" : tabId;
  };
  const initialTabId = currentTabId ?? (typeof window === "undefined" ? "main" : tabFromSearch(window.location.search));
  const shares = shareRows(shareQuery.data);
  const links = shareRows(linkQuery.data);
  const [email, setEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<ShareRole>(DEFAULT_SHARE_ROLE);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [pin, setPin] = useState<string | null>(null);
  const [knownUrl, setKnownUrl] = useState<string | null>(null);
  const [urlField, setUrlField] = useState(false);
  const [linkOptionsOpen, setLinkOptionsOpen] = useState(false);
  const [renewOpen, setRenewOpen] = useState(false);
  const [turnOffOpen, setTurnOffOpen] = useState(false);
  const [selectedLinkId, setSelectedLinkId] = useState<string | null>(null);
  const [newDeliveryOpen, setNewDeliveryOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newTabs, setNewTabs] = useState<string[] | null>(null);
  const [newDownloads, setNewDownloads] = useState(false);
  const [newComments, setNewComments] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editName, setEditName] = useState("");
  const [editTabs, setEditTabs] = useState<string[]>([]);
  const [editPin, setEditPin] = useState<string>(DOC_CURRENT_VERSION);
  const [widenConfirm, setWidenConfirm] = useState<{ patch: LinkPatch; added: string[] } | null>(null);
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);
  const [focusAfter, setFocusAfter] = useState<string | null>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const copyLinkRef = useRef<HTMLButtonElement>(null);
  const createLinkRef = useRef<HTMLButtonElement>(null);
  const turnOffLinkRef = useRef<HTMLButtonElement>(null);
  const renewLinkRef = useRef<HTMLButtonElement>(null);
  const keepItRef = useRef<HTMLButtonElement>(null);
  const cancelRenewRef = useRef<HTMLButtonElement>(null);
  const roleSelects = useRef(new Map<string, HTMLButtonElement>());

  const activeLinks: PublicLinkRow[] =
    links.kind === "ready" ? links.rows.filter((link) => link.revokedLabel === null) : [];
  const activeLink: PublicLinkRow | undefined =
    activeLinks.find((link) => link.id === selectedLinkId) ?? activeLinks[0];
  const publicOn = activeLinks.length > 0;
  const allowedNewTabs = tabsOffered ? (newTabs ?? [initialTabId]) : ["main"];
  const defaultNewTabs = (() => {
    if (!tabsOffered) return ["main"];
    const valid = allowedNewTabs.filter((tabId) => tabId === "main" || knownTabIds.includes(tabId));
    return valid.length === 0 ? ["main"] : valid;
  })();
  const tabsOfLink = (link: PublicLinkRow): string[] | null => (Array.isArray(link.tabs) ? link.tabs : null);
  const isPinned = (link: PublicLinkRow): boolean =>
    link.pinnedRevisionId !== null ||
    link.pinnedRevisionNumber !== null ||
    (link.pinnedRevisions != null && Object.keys(link.pinnedRevisions).length > 0);
  const pinnedLabel = (link: PublicLinkRow): string =>
    link.pinnedRevisionNumber === null ? "Pinned" : `Pinned v${link.pinnedRevisionNumber}`;
  const deliveryLabel = (link: PublicLinkRow): string => {
    if (typeof link.name === "string" && link.name.trim() !== "") return link.name.trim();
    const linkTabs = tabsOfLink(link);
    if (linkTabs === null) return "Main only (legacy)";
    return linkTabs.map(tabNameOf).join(", ") || "Main";
  };
  const tabsSummary = (link: PublicLinkRow): string => {
    const linkTabs = tabsOfLink(link);
    return linkTabs === null ? "Main only" : linkTabs.map(tabNameOf).join(", ");
  };

  useEffect(() => {
    if (typeof window === "undefined") return;
    setKnownUrl(activeLink === undefined ? null : revealedLinkUrlOf(artifactId, activeLink.id));
  }, [artifactId, activeLink?.id, links.kind]);

  useEffect(() => {
    if (!doc || pin === null) return;
    if (!docPinOptions.some((option) => option.value === pin)) setPin(DOC_CURRENT_VERSION);
  }, [doc, docPinOptions, pin]);

  const closeTurnOff = () => {
    setTurnOffOpen(false);
    setFocusAfter("turn-off-link");
  };

  const closeRenew = () => {
    setRenewOpen(false);
    setFocusAfter("renew-link");
  };

  useDismissLayer(
    turnOffOpen || renewOpen,
    () => {
      if (turnOffOpen) closeTurnOff();
      else closeRenew();
    },
    DISMISS_LEVEL.confirmation,
  );

  useEffect(() => {
    if (focusAfter === null) return;
    if (isNamedFocus(focusAfter)) {
      const target =
        focusAfter === "email"
          ? emailRef.current
          : focusAfter === "copy-link"
            ? copyLinkRef.current
            : focusAfter === "create-link"
              ? createLinkRef.current
              : focusAfter === "turn-off-link"
                ? turnOffLinkRef.current
                : focusAfter === "renew-link"
                  ? renewLinkRef.current
                  : focusAfter === "keep-it"
                    ? keepItRef.current
                    : cancelRenewRef.current;
      if (target === null) return;
      target.focus({ preventScroll: true });
      setFocusAfter(null);
      return;
    }
    if (shares.kind !== "ready") return;
    const target = roleSelects.current.get(focusAfter);
    if (target !== undefined) {
      target.focus({ preventScroll: true });
      setFocusAfter(null);
      return;
    }
    if (!shares.rows.some((row) => row.id === focusAfter)) {
      emailRef.current?.focus({ preventScroll: true });
      setFocusAfter(null);
    }
  }, [focusAfter, shares, links, publicOn, linkOptionsOpen, turnOffOpen, renewOpen]);

  const copyAddress = (url: string) => {
    const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
    if (clipboard === undefined) {
      setUrlField(true);
      return;
    }
    void clipboard.writeText(url).then(
      () => {
        setUrlField(false);
        toast.toast("Link copied");
      },
      () => setUrlField(true),
    );
  };

  const invite = (event: FormEvent) => {
    event.preventDefault();
    if (busy !== null || !shareEmailLooksValid(email)) return;
    const target = email.trim();
    const role = inviteRole;
    setBusy("invite");
    setError(null);
    void createShare(artifactId, target, role).then((result) => {
      setBusy(null);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      client.setQueryData<ManageResult<ShareGrant[]>>(queryKeys.artifact.shares(artifactId), (current) =>
        current?.ok ? { ...current, value: [...current.value, result.value] } : current,
      );
      setEmail("");
      emailRef.current?.focus({ preventScroll: true });
      void invalidateShareList(client, artifactId);
      toast.toast("Invitation sent");
    });
  };

  const changeRole = (grant: ShareGrant, role: ShareRole) => {
    if (busy !== null) return;
    setBusy(grant.id);
    setError(null);
    void updateShareRole(artifactId, grant.id, role).then((result) => {
      setBusy(null);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      client.setQueryData<ManageResult<ShareGrant[]>>(queryKeys.artifact.shares(artifactId), (current) =>
        current?.ok
          ? {
              ...current,
              value: current.value.map((row) => (row.id === grant.id ? { ...row, role: result.value.role } : row)),
            }
          : current,
      );
      void invalidateShareList(client, artifactId);
      toast.toast("Role changed");
    });
  };

  const removeGrant = (grant: ShareGrant) => {
    if (busy !== null) return;
    const rows = shares.kind === "ready" ? shares.rows : [];
    const index = rows.findIndex((row) => row.id === grant.id);
    const nextId = index >= 0 ? rows[index + 1]?.id : undefined;
    setBusy(grant.id);
    setError(null);
    void revokeShare(artifactId, grant.id).then((result) => {
      setBusy(null);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      client.setQueryData<ManageResult<ShareGrant[]>>(queryKeys.artifact.shares(artifactId), (current) =>
        current?.ok ? { ...current, value: current.value.filter((row) => row.id !== grant.id) } : current,
      );
      setFocusAfter(nextId ?? "email");
      void invalidateShareList(client, artifactId);
      toast.toast(`Removed ${grant.email}`);
    });
  };

  const turnOn = () => {
    if (busy !== null) return;
    setBusy("link");
    setLinkError(null);
    const tabs = defaultNewTabs;
    const run = async (): Promise<void> => {
      let pinnedRevisions: Record<string, string> | null = null;
      if (pin !== null && doc) {
        const snapshotted = await snapshotDocPinnedVersion(artifactId, {
          tabs,
          versionId: pin === DOC_CURRENT_VERSION ? null : pin,
        });
        if (!snapshotted.ok) {
          setBusy(null);
          setLinkError(`Could not pin this version (${snapshotted.error}).`);
          return;
        }
        pinnedRevisions = snapshotted.pinnedRevisions;
      }
      const input: CreateLinkInput = {
        tabs,
        downloads: newDownloads,
        showComments: newComments && commentsOffered,
        name: newName.trim() === "" ? null : newName.trim(),
        ...(pinnedRevisions === null ? { pinnedRevisionId: doc ? null : pin } : { pinnedRevisions }),
      };
      const result = await createLink(artifactId, input);
      setBusy(null);
      if (!result.ok) {
        setLinkError(result.error);
        return;
      }
      rememberRevealedLinkUrl(artifactId, result.value.linkId, result.value.url);
      setKnownUrl(result.value.url);
      setUrlField(false);
      setNewDeliveryOpen(false);
      setNewName("");
      setNewDownloads(false);
      setNewComments(false);
      setSelectedLinkId(result.value.linkId);
      void invalidateLinkList(client, artifactId);
      copyAddress(result.value.url);
      setFocusAfter("copy-link");
    };
    void run();
  };

  const turnOff = () => {
    if (!activeLink || busy !== null) return;
    setBusy("link");
    setLinkError(null);
    void revokeLink(artifactId, activeLink.id).then((result) => {
      setBusy(null);
      if (!result.ok) {
        setLinkError(result.error);
        return;
      }
      forgetRevealedLinkUrl(artifactId, activeLink.id);
      setTurnOffOpen(false);
      setRenewOpen(false);
      setEditOpen(false);
      setPreviewSrc(null);
      setKnownUrl(null);
      setUrlField(false);
      setSelectedLinkId(null);
      void invalidateLinkList(client, artifactId);
      toast.toast("Link turned off");
      setFocusAfter("create-link");
    });
  };

  const renew = () => {
    if (!activeLink || busy !== null) return;
    setBusy("rotate");
    setLinkError(null);
    void rotateLink(artifactId, activeLink.id).then((result) => {
      setBusy(null);
      if (!result.ok) {
        setLinkError(result.error);
        return;
      }
      setRenewOpen(false);
      rememberRevealedLinkUrl(artifactId, result.value.linkId, result.value.url);
      setKnownUrl(result.value.url);
      setUrlField(false);
      setSelectedLinkId(result.value.linkId);
      void invalidateLinkList(client, artifactId);
      copyAddress(result.value.url);
      setFocusAfter("copy-link");
    });
  };

  const toggleComments = (showComments: boolean) => {
    if (!activeLink || busy !== null) return;
    setBusy("link");
    setLinkError(null);
    void setLinkShowComments(artifactId, activeLink.id, showComments).then((result) => {
      setBusy(null);
      if (!result.ok) setLinkError(result.error);
      else void invalidateLinkList(client, artifactId);
    });
  };

  const patchSelected = (patch: LinkPatch, onDone?: () => void) => {
    if (!activeLink || busy !== null) return;
    setBusy("link");
    setLinkError(null);
    void patchLink(artifactId, activeLink.id, patch).then((result) => {
      setBusy(null);
      if (!result.ok) {
        setLinkError(result.error);
        return;
      }
      void invalidateLinkList(client, artifactId);
      onDone?.();
    });
  };

  const toggleDownloads = (downloads: boolean) => {
    patchSelected({ downloads }, () => toast.toast(downloads ? "Downloads allowed" : "Downloads turned off"));
  };

  const openNewDelivery = () => {
    setEditOpen(false);
    setWidenConfirm(null);
    setTurnOffOpen(false);
    setPreviewSrc(null);
    setLinkError(null);
    setPin(null);
    setNewTabs(null);
    setNewDownloads(false);
    setNewComments(false);
    setNewDeliveryOpen(true);
  };

  const openEditDelivery = () => {
    if (!activeLink) return;
    setNewDeliveryOpen(false);
    setTurnOffOpen(false);
    setPreviewSrc(null);
    setLinkError(null);
    setWidenConfirm(null);
    setEditName(activeLink.name ?? "");
    const linkTabs = tabsOfLink(activeLink);
    setEditTabs(linkTabs !== null ? [...linkTabs] : ["main"]);
    setEditPin(DOC_CURRENT_VERSION);
    setEditOpen(true);
  };

  const previewNewDelivery = () => {
    const params = new URLSearchParams();
    params.set("tabs", defaultNewTabs.join(","));
    if (pin !== null) {
      params.set("mode", "pinned");
      if (doc) params.set("docVersion", pin);
      else if (pin !== "") params.set("revision", pin);
    }
    if (newDownloads) params.set("downloads", "1");
    if (newComments && commentsOffered) params.set("showComments", "1");
    setPreviewSrc(`/api/artifacts/${encodeURIComponent(artifactId)}/delivery-preview?${params.toString()}`);
  };

  const previewActiveDelivery = () => {
    if (!activeLink) return;
    setPreviewSrc(
      `/api/artifacts/${encodeURIComponent(artifactId)}/delivery-preview?linkId=${encodeURIComponent(activeLink.id)}`,
    );
  };

  const selectedEditTabs = (() => {
    if (!tabsOffered) return ["main"];
    const valid = editTabs.filter((tabId) => tabId === "main" || knownTabIds.includes(tabId));
    return valid.length === 0 ? ["main"] : valid;
  })();

  const saveEditDelivery = () => {
    if (!activeLink || busy !== null) return;
    const currentTabs = tabsOfLink(activeLink) ?? ["main"];
    const nextTabs = selectedEditTabs;
    const added = nextTabs.filter((tabId) => !currentTabs.includes(tabId));
    const patch: LinkPatch = {
      name: editName.trim() === "" ? null : editName.trim(),
      tabs: nextTabs,
    };
    if (added.length > 0) {
      setWidenConfirm({ patch, added });
      return;
    }
    patchSelected(patch, () => {
      setEditOpen(false);
      toast.toast("Delivery updated");
    });
  };

  const pinCurrentSelection = () => {
    if (!activeLink || busy !== null) return;
    const selectedTabs = tabsOfLink(activeLink) ?? ["main"];
    const map: Record<string, string> = {};
    for (const tabId of selectedTabs) {
      if (tabId === "main") {
        const latest = revisions[0]?.id ?? knownTabs.find((tab) => tab.tabId === "main")?.currentRevisionId ?? null;
        if (latest === null) {
          setLinkError("Publish a version before pinning this delivery.");
          return;
        }
        map[tabId] = latest;
      } else {
        const tab = knownTabs.find((entry) => entry.tabId === tabId);
        if (tab === undefined || tab.currentRevisionId === null) {
          setLinkError(`Publish ${tabNameOf(tabId)} before pinning this delivery.`);
          return;
        }
        map[tabId] = tab.currentRevisionId;
      }
    }
    patchSelected({ pinnedRevisions: map }, () => {
      setEditOpen(false);
      toast.toast("Delivery pinned");
    });
  };

  const pinDocSelection = async (version: string, done: () => void): Promise<void> => {
    if (!activeLink || busy !== null) return;
    setBusy("link");
    setLinkError(null);
    const snapshotted = await snapshotDocPinnedVersion(artifactId, {
      tabs: selectedEditTabs,
      versionId: version === DOC_CURRENT_VERSION ? null : version,
    });
    if (!snapshotted.ok) {
      setBusy(null);
      setLinkError(`Could not pin this version (${snapshotted.error}).`);
      return;
    }
    const patched = await patchLink(artifactId, activeLink.id, { pinnedRevisions: snapshotted.pinnedRevisions });
    setBusy(null);
    if (!patched.ok) {
      setLinkError(patched.error);
      return;
    }
    void invalidateLinkList(client, artifactId);
    done();
  };

  const ownerName = owner?.name?.trim() || "You";

  return (
    <div className="min-w-0">
      <InviteRow
        email={email}
        setEmail={(value) => {
          setEmail(value);
          if (error !== null) setError(null);
        }}
        inputRef={emailRef}
        role={inviteRole}
        setRole={setInviteRole}
        busy={busy}
        error={error}
        invite={invite}
        frame={frame}
        portalContainer={portalContainer}
      />

      {shares.kind === "loading" ? (
        <div className="mt-[14px] grid grid-cols-[minmax(0,1fr)] gap-2" aria-busy="true" aria-label="Loading people">
          {[0, 1].map((index) => (
            <div key={index} className="flex h-7 min-w-0 items-center gap-2" data-share-skeleton="">
              <span className="size-7 flex-none rounded-full bg-surface-3" />
              <span className="h-3.5 min-w-0 flex-1 rounded-md bg-surface-3" />
              <span className="h-[34px] w-[132px] flex-none rounded-[7px] bg-surface-2" />
            </div>
          ))}
        </div>
      ) : null}

      {shares.kind === "error" ? (
        <div className="mt-[14px] grid grid-cols-[minmax(0,1fr)] gap-2">
          <p role="alert" className="m-0 text-[13px] text-danger-text">
            Sharing could not be loaded. {shares.detail}
          </p>
          <ArtifactWindowButton className={cn("w-fit", sizes.h)} onClick={() => void shareQuery.refetch()}>
            Retry
          </ArtifactWindowButton>
        </div>
      ) : null}

      {shares.kind === "ready" ? (
        <div className="mt-[14px] grid grid-cols-[minmax(0,1fr)] gap-2">
          <div className="flex h-7 min-w-0 items-center gap-2">
            <UserAvatar image={owner?.image} name={owner?.name} aria-label="Your avatar" />
            <span className="min-w-0 flex-1 truncate text-[14px] text-fg">{ownerName}</span>
            <span className="pr-2 text-[13px] text-fg-muted">Owner</span>
          </div>
          {shares.rows.map((grant) => (
            <div key={grant.id} className={cn("flex min-h-[34px] min-w-0 items-center gap-2", sizes.minH)}>
              <Avatar>{grant.email.slice(0, 2).toUpperCase()}</Avatar>
              <span className="min-w-0 flex-1 truncate text-[14px] text-fg" title={`Since ${grant.createdLabel}`}>
                {grant.email}
              </span>
              <Select
                ref={(node) => {
                  if (node === null) roleSelects.current.delete(grant.id);
                  else roleSelects.current.set(grant.id, node);
                }}
                label={`Role for ${grant.email}`}
                className={cn("w-[132px] shrink-0", sizes.h)}
                value={grant.role}
                options={ROLE_OPTIONS}
                busy={busy === grant.id}
                portalContainer={portalContainer}
                action={{ label: "Remove", danger: true, onSelect: () => removeGrant(grant) }}
                onChange={(next) => {
                  if (!isShareRole(next) || next === grant.role) return;
                  changeRole(grant, next);
                }}
              />
            </div>
          ))}
        </div>
      ) : null}

      <div className="mt-3 mb-2 h-px bg-line" />

      <div className={cn("flex h-8 items-center gap-2", sizes.h)}>
        <Icon name="globe" className="size-[18px]" />
        <span className="min-w-0 flex-1 truncate text-[14px] text-fg">
          {publicOn
            ? activeLinks.length > 1
              ? `${activeLinks.length} public deliveries`
              : "Anyone with the link can view"
            : "No public link"}
        </span>
        {links.kind === "ready" && !publicOn ? (
          <ToolbarButton
            ref={createLinkRef}
            label="Create public link"
            icon="plus"
            size="sm"
            className={cn("h-8 w-8", sizes.square)}
            tooltipAlign="end"
            disabledReason={busy === "link" ? "One moment" : undefined}
            onClick={openNewDelivery}
          />
        ) : null}
        {publicOn ? (
          <>
            <ToolbarButton
              ref={copyLinkRef}
              label="Copy public link"
              icon="copy"
              size="sm"
              className={cn("h-8 w-8", sizes.square)}
              tooltipAlign="end"
              disabledReason={knownUrl === null ? LINK_COPY_REASON : undefined}
              onClick={() => {
                if (knownUrl !== null) copyAddress(knownUrl);
              }}
            />
            <ToolbarButton
              ref={turnOffLinkRef}
              label="Turn off this link"
              icon="unlink"
              size="sm"
              className={cn("h-8 w-8", sizes.square)}
              tooltipAlign="end"
              pressed={turnOffOpen}
              onClick={() => {
                if (turnOffOpen) {
                  closeTurnOff();
                  return;
                }
                setRenewOpen(false);
                setTurnOffOpen(true);
                setFocusAfter("keep-it");
              }}
            />
            <ToolbarButton
              label="Create another delivery"
              icon="plus"
              size="sm"
              className={cn("h-8 w-8", sizes.square)}
              tooltipAlign="end"
              disabledReason={busy === "link" ? "One moment" : undefined}
              onClick={openNewDelivery}
            />
          </>
        ) : null}
      </div>

      {urlField && knownUrl !== null ? (
        <input
          readOnly
          aria-label="Public link address"
          value={knownUrl}
          onFocus={(event) => event.currentTarget.select()}
          className={cn(
            "mt-2 h-9 w-full min-w-0 rounded-md border border-line-strong bg-bg px-3 font-mono text-[12.5px] text-fg outline-none select-all",
            sizes.h,
          )}
        />
      ) : null}

      {links.kind === "ready" && !publicOn ? (
        <p className="mt-1 mb-0 text-[12px] text-fg-muted">Only people you invite can open it.</p>
      ) : null}
      {links.kind === "error" ? (
        <p role="alert" className="mt-2 mb-0 text-[13px] text-danger-text">
          {links.detail}
        </p>
      ) : null}

      {linkError === null ? null : (
        <p role="alert" className="mt-2 mb-0 text-[13px] text-danger-text">
          {linkError}
        </p>
      )}

      {publicOn && !turnOffOpen && activeLinks.length > 1 ? (
        <div className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-1.5" role="group" aria-label="Public deliveries">
          {activeLinks.map((link) => (
            <button
              key={link.id}
              type="button"
              aria-pressed={activeLink?.id === link.id}
              className={cn(
                "flex min-h-9 min-w-0 cursor-pointer items-center justify-between gap-2 rounded-[7px] border px-2.5 text-left text-[13px] transition-colors",
                activeLink?.id === link.id
                  ? "border-line-strong bg-surface-2 text-fg"
                  : "border-line bg-transparent text-fg-muted hover:text-fg",
              )}
              onClick={() => {
                setSelectedLinkId(link.id);
                setEditOpen(false);
                setWidenConfirm(null);
                setPreviewSrc(null);
                setTurnOffOpen(false);
              }}
            >
              <span className="min-w-0 truncate">{deliveryLabel(link)}</span>
              <span className="flex-none text-[12px] text-fg-muted">{isPinned(link) ? pinnedLabel(link) : "Live"}</span>
            </button>
          ))}
        </div>
      ) : null}

      {turnOffOpen ? (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
          <p className="m-0 text-[13px] text-fg-muted">
            Turn off this link? It stops working right away for everyone who has it.
          </p>
          <div className="flex flex-wrap gap-2">
            <ArtifactWindowButton primary className={sizes.h} onClick={turnOff} disabled={busy === "link"}>
              Turn off
            </ArtifactWindowButton>
            <ArtifactWindowButton ref={keepItRef} className={sizes.h} onClick={closeTurnOff} disabled={busy === "link"}>
              Keep it
            </ArtifactWindowButton>
          </div>
        </div>
      ) : null}
      {!turnOffOpen ? (
        <>
          {publicOn && activeLink && commentsOffered ? (
            <label className={cn("flex h-9 cursor-pointer items-center gap-2 text-[14px] text-fg", sizes.h)}>
              <span aria-hidden="true" className="w-[18px] flex-none" />
              <span className="min-w-0 flex-1">Show comments to visitors</span>
              <input
                type="checkbox"
                className="m-0 mr-[9px] size-[18px] flex-none cursor-pointer accent-[var(--fg)]"
                checked={activeLink.showComments}
                disabled={busy === "link"}
                onChange={(event) => toggleComments(event.target.checked)}
              />
            </label>
          ) : null}
          {publicOn && activeLink ? (
            <label className={cn("flex h-9 cursor-pointer items-center gap-2 text-[14px] text-fg", sizes.h)}>
              <span aria-hidden="true" className="w-[18px] flex-none" />
              <span className="min-w-0 flex-1">Allow downloads</span>
              <input
                type="checkbox"
                className="m-0 mr-[9px] size-[18px] flex-none cursor-pointer accent-[var(--fg)]"
                checked={activeLink.downloads}
                disabled={busy === "link"}
                onChange={(event) => toggleDownloads(event.target.checked)}
              />
            </label>
          ) : null}
          {publicOn && activeLink ? (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
              <p className="m-0 text-[12.5px] text-fg-muted">
                Tabs: {tabsSummary(activeLink)} ·{" "}
                {isPinned(activeLink)
                  ? activeLink.pinnedRevisionNumber === null
                    ? "Pinned version"
                    : `Pinned to version ${activeLink.pinnedRevisionNumber}`
                  : "Live link"}
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  className={cn(
                    "inline-flex cursor-pointer items-center border-0 bg-transparent p-0 text-[13px] text-fg-muted underline underline-offset-[3px] transition-colors duration-120 hover:text-fg",
                    sizes.h,
                  )}
                  onClick={openEditDelivery}
                >
                  Edit delivery
                </button>
                <button
                  type="button"
                  className={cn(
                    "inline-flex cursor-pointer items-center border-0 bg-transparent p-0 text-[13px] text-fg-muted underline underline-offset-[3px] transition-colors duration-120 hover:text-fg",
                    sizes.h,
                  )}
                  onClick={previewActiveDelivery}
                >
                  Preview as recipient
                </button>
              </div>
            </div>
          ) : null}
        </>
      ) : null}

      {turnOffOpen ? null : (
        <div className={cn("flex h-8 items-center gap-2", sizes.h)}>
          <span aria-hidden="true" className="w-[18px] flex-none" />
          <button
            type="button"
            aria-expanded={linkOptionsOpen}
            className="inline-flex h-full cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-[13px] text-fg-muted transition-colors duration-120 hover:text-fg"
            onClick={() => setLinkOptionsOpen((current) => !current)}
          >
            Link options
            <Icon name={linkOptionsOpen ? "chev-up" : "chev"} className="size-3" />
          </button>
        </div>
      )}

      {newDeliveryOpen && !turnOffOpen ? (
        <section
          aria-label="New delivery"
          className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-2 rounded-[8px] border border-line bg-surface-2 p-2.5"
        >
          <p className="m-0 text-[13px] text-fg-muted">
            Choose the tabs and mode, then review the delivery before sharing.
          </p>
          <label className="grid grid-cols-[minmax(0,1fr)] gap-1 text-[12.5px] text-fg-muted">
            Delivery name
            <input
              type="text"
              aria-label="Delivery name"
              placeholder="Optional name, e.g. Client proposal"
              maxLength={80}
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              className={cn(
                "w-full min-w-0 rounded-md border border-line-strong bg-bg px-2.5 text-[13px] text-fg outline-none",
                sizes.h,
              )}
            />
          </label>
          {tabsOffered ? (
            <fieldset className="m-0 grid grid-cols-[minmax(0,1fr)] gap-1 border-0 p-0">
              <legend className="text-[12.5px] text-fg-muted">Tabs in this delivery</legend>
              {knownTabs.map((tab) => {
                const checked = defaultNewTabs.includes(tab.tabId);
                const label = tab.name.trim() === "" ? (tab.tabId === "main" ? "Main" : tab.tabId) : tab.name;
                return (
                  <label key={tab.tabId} className="flex min-h-8 cursor-pointer items-center gap-2 text-[13px] text-fg">
                    <input
                      type="checkbox"
                      className="m-0 size-4 shrink-0 accent-[var(--fg)]"
                      checked={checked}
                      onChange={(event) => {
                        if (!event.target.checked && defaultNewTabs.length <= 1) return;
                        setNewTabs(
                          event.target.checked
                            ? [...defaultNewTabs, tab.tabId]
                            : defaultNewTabs.filter((entry) => entry !== tab.tabId),
                        );
                      }}
                    />
                    <span>{label}</span>
                  </label>
                );
              })}
              <p className="m-0 text-[12px] text-fg-muted">
                New tabs are not added automatically. The current tab starts selected.
              </p>
            </fieldset>
          ) : null}
          <div className="grid grid-cols-[minmax(0,1fr)] gap-1">
            <span className="text-[12.5px] text-fg-muted">Link mode</span>
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Link mode">
              <button
                type="button"
                aria-pressed={pin === null}
                className={cn(
                  "min-h-8 cursor-pointer rounded-[7px] border px-2.5 text-[12.5px]",
                  pin === null ? "border-line-strong bg-bg text-fg" : "border-line bg-transparent text-fg-muted",
                )}
                onClick={() => setPin(null)}
              >
                Live link
              </button>
              <button
                type="button"
                aria-pressed={pin !== null}
                disabled={!doc && revisions.length === 0}
                className={cn(
                  "min-h-8 cursor-pointer rounded-[7px] border px-2.5 text-[12.5px] disabled:cursor-not-allowed disabled:opacity-50",
                  pin !== null ? "border-line-strong bg-bg text-fg" : "border-line bg-transparent text-fg-muted",
                )}
                onClick={() => setPin(doc ? DOC_CURRENT_VERSION : (revisions[0]?.id ?? null))}
              >
                Pinned version
              </button>
            </div>
            <p className="m-0 text-[12px] text-fg-muted">
              {pin === null
                ? "Live links show a notice and follow the latest saved content and title."
                : "Pinned links keep their title, tabs and resources stable until you update them."}
            </p>
            {doc ? (
              <p className="m-0 text-[12px] text-fg-muted">
                {docPinOptions.length <= 1
                  ? "Pinning the current version saves a snapshot of the latest content for this link. No named versions yet: save one from History to pin it here."
                  : "Pinning the current version saves a snapshot of the latest content for this link; named versions keep their saved content."}
              </p>
            ) : null}
            {doc && docEmpty && pin !== null ? (
              <p role="note" className="m-0 text-[12px] text-danger-text">
                This document is still empty: the link will show an empty page until you add content.
              </p>
            ) : null}
          </div>
          {pin !== null ? (
            doc ? (
              <Select
                label="Version the link stays on"
                className={cn("w-full", sizes.h)}
                value={pin}
                options={docPinOptions}
                search={docPinOptions.length > 8 ? "Search versions" : undefined}
                portalContainer={portalContainer}
                onChange={(next) => setPin(next)}
              />
            ) : (
              <Select
                label="Version the link stays on"
                className={cn("w-full", sizes.h)}
                value={pin}
                options={revisions.map((revision) => ({
                  value: revision.id,
                  label: `Version ${revision.number} · ${dayOf(revision.createdAt)}`,
                }))}
                search={revisions.length > 8 ? "Search versions" : undefined}
                portalContainer={portalContainer}
                onChange={(next) => setPin(next)}
              />
            )
          ) : null}
          <label className="flex min-h-8 cursor-pointer items-center gap-2 text-[13px] text-fg">
            <input
              type="checkbox"
              className="m-0 size-4 shrink-0 accent-[var(--fg)]"
              checked={newDownloads}
              onChange={(event) => setNewDownloads(event.target.checked)}
            />
            <span>Allow downloads</span>
          </label>
          {commentsOffered ? (
            <label className="flex min-h-8 cursor-pointer items-center gap-2 text-[13px] text-fg">
              <input
                type="checkbox"
                className="m-0 size-4 shrink-0 accent-[var(--fg)]"
                checked={newComments}
                onChange={(event) => setNewComments(event.target.checked)}
              />
              <span>Show comments to visitors</span>
            </label>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <ArtifactWindowButton className={sizes.h} onClick={previewNewDelivery} disabled={busy === "link"}>
              Preview as recipient
            </ArtifactWindowButton>
            <ArtifactWindowButton
              primary
              className={sizes.h}
              onClick={turnOn}
              disabled={busy === "link" || defaultNewTabs.length === 0 || (pin !== null && pin === "")}
            >
              Create link
            </ArtifactWindowButton>
            <ArtifactWindowButton
              className={sizes.h}
              onClick={() => {
                setNewDeliveryOpen(false);
                setNewTabs(null);
                setPin(null);
              }}
              disabled={busy === "link"}
            >
              Cancel
            </ArtifactWindowButton>
          </div>
        </section>
      ) : null}

      {editOpen && activeLink && !turnOffOpen ? (
        <section
          aria-label="Edit delivery"
          className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-2 rounded-[8px] border border-line bg-surface-2 p-2.5"
        >
          <label className="grid grid-cols-[minmax(0,1fr)] gap-1 text-[12.5px] text-fg-muted">
            Delivery name
            <input
              type="text"
              aria-label="Delivery name in edit"
              placeholder="Optional name"
              maxLength={80}
              value={editName}
              onChange={(event) => setEditName(event.target.value)}
              className={cn(
                "w-full min-w-0 rounded-md border border-line-strong bg-bg px-2.5 text-[13px] text-fg outline-none",
                sizes.h,
              )}
            />
          </label>
          {tabsOffered ? (
            <fieldset className="m-0 grid grid-cols-[minmax(0,1fr)] gap-1 border-0 p-0">
              <legend className="text-[12.5px] text-fg-muted">Tabs in this delivery</legend>
              {knownTabs.map((tab) => {
                const label = tab.name.trim() === "" ? (tab.tabId === "main" ? "Main" : tab.tabId) : tab.name;
                const legacyLock = tabsOfLink(activeLink) === null && tab.tabId !== "main";
                const checked = selectedEditTabs.includes(tab.tabId);
                return (
                  <label
                    key={tab.tabId}
                    className={cn(
                      "flex min-h-8 items-center gap-2 text-[13px]",
                      legacyLock ? "cursor-not-allowed text-fg-disabled" : "cursor-pointer text-fg",
                    )}
                  >
                    <input
                      type="checkbox"
                      className="m-0 size-4 shrink-0 accent-[var(--fg)]"
                      checked={checked}
                      disabled={legacyLock}
                      onChange={(event) => {
                        if (!event.target.checked && selectedEditTabs.length <= 1) return;
                        setEditTabs(
                          event.target.checked
                            ? [...selectedEditTabs, tab.tabId]
                            : selectedEditTabs.filter((entry) => entry !== tab.tabId),
                        );
                      }}
                    />
                    <span>{label}</span>
                  </label>
                );
              })}
              {tabsOfLink(activeLink) === null ? (
                <p className="m-0 text-[12px] text-fg-muted">Legacy links stay on Main only.</p>
              ) : null}
            </fieldset>
          ) : null}
          {doc ? (
            <Select
              label="Version the link stays on"
              className={cn("w-full", sizes.h)}
              value={editPin}
              options={docPinOptions}
              search={docPinOptions.length > 8 ? "Search versions" : undefined}
              portalContainer={portalContainer}
              onChange={(next) => setEditPin(next)}
            />
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {!isPinned(activeLink) ? (
              <ArtifactWindowButton
                className={sizes.h}
                onClick={
                  doc
                    ? () =>
                        void pinDocSelection(editPin, () => {
                          setEditOpen(false);
                          toast.toast("Delivery pinned");
                        })
                    : pinCurrentSelection
                }
                disabled={busy === "link"}
              >
                Use a pinned version
              </ArtifactWindowButton>
            ) : (
              <>
                <ArtifactWindowButton
                  className={sizes.h}
                  onClick={
                    doc
                      ? () =>
                          void pinDocSelection(editPin, () => {
                            setEditOpen(false);
                            toast.toast("Pinned version updated");
                          })
                      : () =>
                          patchSelected({ repinToCurrent: true }, () => {
                            setEditOpen(false);
                            toast.toast("Pinned version updated");
                          })
                  }
                  disabled={busy === "link"}
                >
                  Update pinned version
                </ArtifactWindowButton>
                <ArtifactWindowButton
                  className={sizes.h}
                  onClick={() =>
                    patchSelected({ pinnedRevisions: null }, () => {
                      setEditOpen(false);
                      toast.toast("Delivery now follows the latest content");
                    })
                  }
                  disabled={busy === "link"}
                >
                  Follow latest content
                </ArtifactWindowButton>
              </>
            )}
          </div>
          {widenConfirm === null ? (
            <div className="flex flex-wrap gap-2">
              <ArtifactWindowButton primary className={sizes.h} onClick={saveEditDelivery} disabled={busy === "link"}>
                Save delivery
              </ArtifactWindowButton>
              <ArtifactWindowButton
                className={sizes.h}
                onClick={() => {
                  setEditOpen(false);
                  setWidenConfirm(null);
                }}
                disabled={busy === "link"}
              >
                Cancel
              </ArtifactWindowButton>
            </div>
          ) : (
            <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
              <p className="m-0 text-[13px] text-fg-muted">
                Add tabs to this link? Adding {widenConfirm.added.map(tabNameOf).join(", ")} grants access to everyone
                who already has the link.
              </p>
              <div className="flex flex-wrap gap-2">
                <ArtifactWindowButton
                  primary
                  className={sizes.h}
                  onClick={() => {
                    const pending = widenConfirm;
                    setWidenConfirm(null);
                    patchSelected(pending.patch, () => {
                      setEditOpen(false);
                      toast.toast("Delivery updated");
                    });
                  }}
                  disabled={busy === "link"}
                >
                  Add tabs and save
                </ArtifactWindowButton>
                <ArtifactWindowButton
                  className={sizes.h}
                  onClick={() => setWidenConfirm(null)}
                  disabled={busy === "link"}
                >
                  Cancel
                </ArtifactWindowButton>
              </div>
            </div>
          )}
        </section>
      ) : null}

      {previewSrc !== null ? (
        <section aria-label="Recipient preview" className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-1.5">
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 text-[12.5px] text-fg-muted">
              Recipient preview: this is what a visitor with this link can read.
            </span>
            <button
              type="button"
              className="flex-none cursor-pointer border-0 bg-transparent p-0 text-[12.5px] text-fg-muted underline underline-offset-[3px] hover:text-fg"
              onClick={() => setPreviewSrc(null)}
            >
              Close preview
            </button>
          </div>
          <iframe
            title="Recipient preview"
            src={previewSrc}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            className="h-[420px] max-h-[60vh] w-full min-w-0 rounded-[8px] border border-line bg-bg"
          />
        </section>
      ) : null}

      {linkOptionsOpen && !turnOffOpen ? (
        <div className="mt-2 grid grid-cols-[minmax(0,1fr)] gap-2">
          {publicOn && activeLink ? (
            <>
              <p className="m-0 text-[13px] text-fg-muted">
                {!isPinned(activeLink)
                  ? "This link follows the latest publication."
                  : activeLink.pinnedRevisionNumber === null
                    ? "This link stays on its pinned version; newer publications do not change it."
                    : `This link stays on version ${activeLink.pinnedRevisionNumber}; newer publications do not change it.`}
              </p>
              {renewOpen ? (
                <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
                  <p className="m-0 text-[13px] text-fg-muted">
                    Renew this link? The current address stops working for everyone who has it.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <ArtifactWindowButton primary className={sizes.h} onClick={renew} disabled={busy === "rotate"}>
                      Renew
                    </ArtifactWindowButton>
                    <ArtifactWindowButton
                      ref={cancelRenewRef}
                      className={sizes.h}
                      onClick={closeRenew}
                      disabled={busy === "rotate"}
                    >
                      Cancel
                    </ArtifactWindowButton>
                  </div>
                </div>
              ) : (
                <button
                  ref={renewLinkRef}
                  type="button"
                  className={cn(
                    "inline-flex w-fit cursor-pointer items-center border-0 bg-transparent p-0 text-[13px] text-fg-muted underline underline-offset-[3px] transition-colors duration-120 hover:text-fg",
                    sizes.h,
                  )}
                  onClick={() => {
                    setRenewOpen(true);
                    setFocusAfter("cancel-renew");
                  }}
                >
                  Renew link
                </button>
              )}
            </>
          ) : (
            <fieldset className="m-0 grid grid-cols-[minmax(0,1fr)] gap-1.5 border-0 p-0">
              <legend className="sr-only">Link options</legend>
              <label className={cn("flex min-h-9 cursor-pointer items-center gap-2.5 text-[13px] text-fg", sizes.minH)}>
                <input
                  type="radio"
                  name="link-scope"
                  className="size-4 accent-[var(--fg)]"
                  checked={pin === null}
                  onChange={() => setPin(null)}
                />
                Follow the latest publication
              </label>
              <label className={cn("flex min-h-9 cursor-pointer items-center gap-2.5 text-[13px] text-fg", sizes.minH)}>
                <input
                  type="radio"
                  name="link-scope"
                  className="size-4 accent-[var(--fg)]"
                  checked={pin !== null}
                  onChange={() => setPin(doc ? DOC_CURRENT_VERSION : (revisions[0]?.id ?? null))}
                />
                Stay on one version
              </label>
              {pin !== null ? (
                doc ? (
                  <Select
                    label="Version the link stays on"
                    className={cn("w-full", sizes.h)}
                    value={pin}
                    options={docPinOptions}
                    search={docPinOptions.length > 8 ? "Search versions" : undefined}
                    portalContainer={portalContainer}
                    onChange={(next) => setPin(next)}
                  />
                ) : (
                  <Select
                    label="Version the link stays on"
                    className={cn("w-full", sizes.h)}
                    value={pin}
                    options={revisions.map((revision) => ({
                      value: revision.id,
                      label: `Version ${revision.number} · ${dayOf(revision.createdAt)}`,
                    }))}
                    search={revisions.length > 8 ? "Search versions" : undefined}
                    portalContainer={portalContainer}
                    onChange={(next) => setPin(next)}
                  />
                )
              ) : null}
            </fieldset>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function ShareWindow({
  open,
  onOpenChange,
  artifactId,
  kind,
  currentTabId,
  portalContainer,
  returnFocus,
  shouldReturnFocus,
  outsideIgnoreRef,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  artifactId: string;
  kind?: string;
  currentTabId?: string;
  portalContainer?: HTMLElement | null;
  returnFocus?: React.RefObject<HTMLElement | null>;
  shouldReturnFocus?: () => boolean;
  outsideIgnoreRef?: React.RefObject<HTMLElement | null>;
}) {
  return (
    <ArtifactPopover
      open={open}
      onOpenChange={onOpenChange}
      title="Share"
      width={340}
      align="end"
      portalContainer={portalContainer}
      returnFocus={returnFocus}
      shouldReturnFocus={shouldReturnFocus}
      outsideIgnoreRef={outsideIgnoreRef}
    >
      <ShareContent artifactId={artifactId} kind={kind} currentTabId={currentTabId} portalContainer={portalContainer} />
    </ArtifactPopover>
  );
}

export default function ShareModal({
  artifactId,
  title,
  kind,
  onClose,
  returnFocus,
}: {
  artifactId: string;
  title: string;
  kind?: string;
  onClose: () => void;
  returnFocus?: React.RefObject<HTMLElement | null>;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        aria-describedby={undefined}
        className="max-w-[480px]"
        onCloseAutoFocus={(event) => {
          const target = returnFocus?.current ?? null;
          if (target === null || !target.isConnected) return;
          event.preventDefault();
          target.focus({ preventScroll: true });
        }}
      >
        <DialogHead />
        <DialogTitle className="text-[18px]">Share “{title}”</DialogTitle>
        <DialogSection className="min-h-0 grid-cols-[minmax(0,1fr)] overflow-y-auto border-t-0 pt-4 pb-6">
          <div className="min-w-0">
            <ShareContent artifactId={artifactId} kind={kind} frame="viewport" />
          </div>
        </DialogSection>
      </DialogContent>
    </Dialog>
  );
}
