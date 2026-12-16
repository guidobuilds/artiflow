import { useEffect } from "react";
import { useQueryErrorResetBoundary, type QueryClient } from "@tanstack/react-query";
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  redirect,
  useLocation,
  type ErrorComponentProps,
  type SearchSchemaInput,
} from "@tanstack/react-router";

import { Button } from "@/components/ui/button.tsx";
import AccountPage from "./AccountPage.tsx";
import AdminAccessPage from "./AdminAccessPage.tsx";
import AdminInvitationsPage from "./AdminInvitationsPage.tsx";
import AdminPasswordPolicyPage from "./AdminPasswordPolicyPage.tsx";
import AdminSsoPage from "./AdminSsoPage.tsx";
import AdminUsersPage from "./AdminUsersPage.tsx";
import CanvasEditorPage from "./canvas/CanvasEditorPage.tsx";
import DeckPage from "./deck/DeckPage.tsx";
import ConsentPage from "./ConsentPage.tsx";
import { getDocument } from "./editor-api.ts";
import EditorPage from "./EditorPage.tsx";
import LibraryPage from "./LibraryPage.tsx";
import HtmlViewPage from "./view/HtmlViewPage.tsx";
import LoginPage from "./LoginPage.tsx";
import NotFoundPage from "./NotFoundPage.tsx";
import RegisterPage from "./RegisterPage.tsx";
import ResetPage from "./ResetPage.tsx";
import { queryClient } from "./query/client.ts";
import { queryKeys } from "./query/keys.ts";
import { signedOutRedirect } from "./route-guards.ts";
import {
  canvasRouteOf,
  canvasSearch,
  deckSearch,
  parseAdminUsersSearch,
  parseCanvasSearch,
  parseDeckSearch,
  parseEditorSearch,
  parseLibrarySearch,
  parseViewSearch,
  presentMigrationOf,
  type AdminUsersSearchParams,
  type CanvasSearchParams,
  type DeckSearchParams,
  type EditorSearchParams,
  type LibrarySearchParams,
  type ViewSearchParams,
} from "./route-search.ts";
import { canvasOpeningOf } from "./canvas/canvas-opening.ts";
import { deckFrameFallsBack, deckSlideOf } from "./deck/deck-slides.ts";
import { getPublishedScene, getScene } from "./canvas/scene-api.ts";

const ARTIFACT_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

const validateLibrarySearch = (search: LibrarySearchParams & SearchSchemaInput) => parseLibrarySearch(search);
const validateAdminUsersSearch = (search: AdminUsersSearchParams & SearchSchemaInput) => parseAdminUsersSearch(search);
const validateCanvasSearch = (search: CanvasSearchParams & SearchSchemaInput) => parseCanvasSearch(search);
const validateDeckSearch = (search: DeckSearchParams & SearchSchemaInput) => parseDeckSearch(search);
const validateEditorSearch = (search: EditorSearchParams & SearchSchemaInput) => parseEditorSearch(search);
const validateViewSearch = (search: ViewSearchParams & SearchSchemaInput) => parseViewSearch(search);

function fragmentOf(hash: string): string {
  return hash === "" ? "" : `#${hash}`;
}

const requireSession = async ({
  context,
  location,
}: {
  context: { queryClient: QueryClient };
  location: { pathname: string; searchStr: string };
}): Promise<void> => {
  const target = await signedOutRedirect(context.queryClient, location.pathname, location.searchStr);
  if (target !== null) throw redirect(target);
};

function RouteError({ reset }: ErrorComponentProps) {
  const queryErrorResetBoundary = useQueryErrorResetBoundary();

  useEffect(() => {
    queryErrorResetBoundary.reset();
  }, [queryErrorResetBoundary]);

  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 px-[clamp(20px,5vw,64px)] text-center">
      <h1 className="display text-[32px]">This screen could not load</h1>
      <p role="alert" className="text-fg-muted">
        Try again, or go back to your library.
      </p>
      <div className="flex items-center gap-3">
        <Button variant="primary" onClick={reset}>
          Try again
        </Button>
        <a className="text-fg underline" href="/">
          Back to your library
        </a>
      </div>
    </main>
  );
}

function ConnectRoute() {
  return <LibraryPage connect />;
}

function IndexRoute() {
  const { filter, kind } = indexRoute.useSearch();
  return <LibraryPage filter={filter} kind={kind} />;
}

function LibraryRoute() {
  const { filter, kind } = libraryRoute.useSearch();
  return <LibraryPage filter={filter} kind={kind} />;
}

function AdminUsersRoute() {
  const search = adminUsersRoute.useSearch();
  return <AdminUsersPage filter={search} />;
}

function LoginRoute() {
  return <LoginPage search={window.location.search} />;
}

function ConsentRoute() {
  return <ConsentPage search={window.location.search} />;
}

function RegisterRoute() {
  const location = useLocation();
  return <RegisterPage hash={fragmentOf(location.hash)} />;
}

function ResetRoute() {
  const location = useLocation();
  return <ResetPage hash={fragmentOf(location.hash)} />;
}

function EditorRoute() {
  const { artifactId } = editorRoute.useParams();
  return <EditorPage artifactId={artifactId} />;
}

function CanvasRoute() {
  const { artifactId } = canvasRoute.useParams();
  const search = canvasRoute.useSearch();
  return <CanvasEditorPage artifactId={artifactId} route={canvasRouteOf(search)} />;
}

function DeckRoute() {
  const { artifactId } = deckRoute.useParams();
  const search = deckRoute.useSearch();
  return (
    <DeckPage
      artifactId={artifactId}
      frame={search.frame ?? null}
      revision={search.revision ?? null}
      compare={search.compare ?? null}
    />
  );
}

function ViewRoute() {
  const { artifactId } = viewRoute.useParams();
  const search = viewRoute.useSearch();
  return <HtmlViewPage artifactId={artifactId} revision={search.revision ?? null} focus={search.view === "focus"} />;
}

async function prefetchDocument({
  context,
  params,
}: {
  context: { queryClient: QueryClient };
  params: { artifactId: string };
}) {
  await context.queryClient.prefetchQuery({
    queryKey: queryKeys.artifact.document(params.artifactId),
    queryFn: () => getDocument(params.artifactId),
  });
}

async function prefetchDeck({
  context,
  params,
  location,
}: {
  context: { queryClient: QueryClient };
  params: { artifactId: string };
  location: { search: Record<string, unknown> };
}) {
  const search = parseDeckSearch(location.search);
  const revision = search.revision ?? null;
  const published = await context.queryClient.fetchQuery({
    queryKey: queryKeys.artifact.published(params.artifactId, revision),
    queryFn: () => getPublishedScene(params.artifactId, revision),
  });
  if (!published.ok) return;
  const frame = search.frame ?? null;
  const slides = published.value.scene.frames;
  if (!deckFrameFallsBack(slides, frame)) return;
  const slide = deckSlideOf(slides, frame);
  if (slide === null) return;
  throw redirect({
    to: "/deck/$artifactId",
    params,
    search: deckSearch({ frame: slide.id, revision: search.revision ?? null, compare: search.compare ?? null }),
    replace: true,
    resetScroll: false,
  });
}

async function prefetchScene({
  context,
  location,
  params,
}: {
  context: { queryClient: QueryClient };
  location: { searchStr: string };
  params: { artifactId: string };
}) {
  const migrated = presentMigrationOf(Object.fromEntries(new URLSearchParams(location.searchStr)));
  if (migrated !== null) {
    throw redirect({
      to: "/canvas/$artifactId",
      params,
      search: canvasSearch(migrated),
      replace: true,
      resetScroll: false,
    });
  }
  const published = await context.queryClient.fetchQuery({
    queryKey: queryKeys.artifact.published(params.artifactId),
    queryFn: () => getPublishedScene(params.artifactId),
  });
  if (canvasOpeningOf(published).kind !== "edit") return;
  await context.queryClient.prefetchQuery({
    queryKey: queryKeys.artifact.scene(params.artifactId),
    queryFn: () => getScene(params.artifactId),
  });
}

const rootRoute = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  notFoundComponent: NotFoundPage,
  errorComponent: RouteError,
});

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  validateSearch: validateLibrarySearch,
  beforeLoad: requireSession,
  component: IndexRoute,
});

const libraryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/library",
  validateSearch: validateLibrarySearch,
  beforeLoad: requireSession,
  component: LibraryRoute,
});

const connectRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/connect",
  beforeLoad: requireSession,
  component: ConnectRoute,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  component: LoginRoute,
});

const registerRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/register",
  component: RegisterRoute,
});

const resetRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/reset-password",
  component: ResetRoute,
});

const consentRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/consent",
  component: ConsentRoute,
});

const accountRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/account",
  beforeLoad: requireSession,
  component: AccountPage,
});

const adminUsersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/users",
  validateSearch: validateAdminUsersSearch,
  beforeLoad: requireSession,
  component: AdminUsersRoute,
});

const adminAccessRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/access",
  beforeLoad: requireSession,
  component: AdminAccessPage,
});

const adminSsoRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/sso",
  beforeLoad: requireSession,
  component: AdminSsoPage,
});

const adminPasswordPolicyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/password-policy",
  beforeLoad: requireSession,
  component: AdminPasswordPolicyPage,
});

const adminInvitationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/invitations",
  beforeLoad: requireSession,
  component: AdminInvitationsPage,
});

const editorRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/edit/$artifactId",
  beforeLoad: requireSession,
  loader: prefetchDocument,
  validateSearch: validateEditorSearch,
  params: {
    parse: (params) => (ARTIFACT_ID.test(params.artifactId) ? params : false),
  },
  component: EditorRoute,
});

const canvasRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/canvas/$artifactId",
  validateSearch: validateCanvasSearch,
  beforeLoad: requireSession,
  loader: prefetchScene,
  params: {
    parse: (params) => (ARTIFACT_ID.test(params.artifactId) ? params : false),
  },
  component: CanvasRoute,
});

const deckRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/deck/$artifactId",
  validateSearch: validateDeckSearch,
  beforeLoad: requireSession,
  loader: prefetchDeck,
  params: {
    parse: (params) => (ARTIFACT_ID.test(params.artifactId) ? params : false),
  },
  component: DeckRoute,
});

const viewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/view/$artifactId",
  validateSearch: validateViewSearch,
  beforeLoad: requireSession,
  params: {
    parse: (params) => (ARTIFACT_ID.test(params.artifactId) ? params : false),
  },
  component: ViewRoute,
});

const routeTree = rootRoute.addChildren([
  indexRoute,
  libraryRoute,
  connectRoute,
  loginRoute,
  registerRoute,
  resetRoute,
  consentRoute,
  accountRoute,
  adminUsersRoute,
  adminAccessRoute,
  adminSsoRoute,
  adminPasswordPolicyRoute,
  adminInvitationsRoute,
  editorRoute,
  canvasRoute,
  deckRoute,
  viewRoute,
]);

export const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: "intent",
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
