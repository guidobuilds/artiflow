import type { Assets } from "./assets.ts";
import type { ViewerCommentsConfig, ViewerCommentThread } from "./comments-data.ts";

export type RefreshPlan = { kind: "reload"; metaUrl: string } | { kind: "none" };

export type ViewerRefresh = {
  plan: RefreshPlan;
  revisionNumber: number;
  sha256: string;
  comments?: boolean;
};

export type WrapperComments = {
  nonce: string;
  bridge: string;
  config: unknown;
  assets: Assets;
};

export const refreshPlan = (metaUrl: string): RefreshPlan =>
  metaUrl === "" ? { kind: "none" } : { kind: "reload", metaUrl };

export type ViewerAudience =
  | { readonly kind: "session"; readonly viewerId: string; readonly access: string | null }
  | { readonly kind: "bearer"; readonly viewerId: string }
  | { readonly kind: "public"; readonly showComments: boolean };

export type ViewerChrome = "anonymous" | "none" | "embed";

export type ViewerActions = {
  readonly comment: boolean;
  readonly resolve: boolean;
  readonly deleteOwn: boolean;
  readonly deleteAny: boolean;
};

export type ViewerBannerLink = { readonly href: string; readonly label: string };

export type ViewerBanner = {
  readonly tone: "info" | "warning";
  readonly text: string;
  readonly links: readonly ViewerBannerLink[];
};

export type ViewerRevision = { readonly id: string | null; readonly number: number; readonly sha256: string };

export type ViewerCommentBridge = { readonly nonce: string; readonly script: string };

export type ViewerCommentsPlan =
  | { readonly kind: "none" }
  | {
      readonly kind: "page";
      readonly config: ViewerCommentsConfig;
      readonly assets: Assets;
      readonly bridge: ViewerCommentBridge | null;
    }
  | { readonly kind: "document"; readonly config: ViewerCommentsConfig };

export type ViewerMarginalComments = { readonly config: ViewerCommentsConfig; readonly assets: Assets };

export type DesignRequestShellConfig = {
  readonly nonce: string;
  readonly canComment: boolean;
  readonly commentsEndpoint: string;
  readonly expectedRevisionId: string;
  readonly designId: string;
  readonly designTitle: string;
};

export type ViewerModel = {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly revision: ViewerRevision;
  readonly currentRevision: boolean;
  readonly audience: ViewerAudience;
  readonly chrome: ViewerChrome;
  readonly embed: boolean;
  readonly actions: ViewerActions;
  readonly comments: ViewerCommentsPlan;
  readonly refresh: ViewerRefresh;
  readonly designRequest?: DesignRequestShellConfig | undefined;
  readonly banner?: ViewerBanner | undefined;
};

export const commentThreads = (plan: ViewerCommentsPlan): readonly ViewerCommentThread[] =>
  plan.kind === "none" ? [] : plan.config.threads;

export const commentConfig = (plan: ViewerCommentsPlan): ViewerCommentsConfig | null =>
  plan.kind === "none" ? null : plan.config;

export const marginalComments = (plan: ViewerCommentsPlan): ViewerMarginalComments | undefined =>
  plan.kind === "page" ? { config: plan.config, assets: plan.assets } : undefined;

export const bridgeComments = (plan: ViewerCommentsPlan): WrapperComments | undefined =>
  plan.kind === "page" && plan.bridge !== null
    ? { nonce: plan.bridge.nonce, bridge: plan.bridge.script, config: plan.config, assets: plan.assets }
    : undefined;
