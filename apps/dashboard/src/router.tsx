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
import AccountPage from "./account/AccountPage.tsx";
import AdminAccessPage from "./admin/AdminAccessPage.tsx";
import AdminEmailPage from "./admin/AdminEmailPage.tsx";
import AdminInvitationsPage from "./admin/AdminInvitationsPage.tsx";
import AdminPasswordPolicyPage from "./admin/AdminPasswordPolicyPage.tsx";
import AdminSsoPage from "./admin/AdminSsoPage.tsx";
import AdminUsersPage from "./admin/AdminUsersPage.tsx";
import CanvasEditorPage from "./canvas/CanvasEditorPage.tsx";
import DeckPage from "./deck/DeckPage.tsx";
import ConsentPage from "./auth/ConsentPage.tsx";
import EditorPage from "./doc/EditorPage.tsx";
import LibraryPage from "./library/LibraryPage.tsx";
import HtmlViewPage from "./html/HtmlViewPage.tsx";
import LoginPage from "./auth/LoginPage.tsx";
import NotFoundPage from "./components/app/NotFoundPage.tsx";
import RegisterPage from "./auth/RegisterPage.tsx";
import ResetPage from "./auth/ResetPage.tsx";
import { queryClient } from "./query/client.ts";
import { signedOutRedirect } from "./auth/route-guards.ts";
import {
  canvasRouteOf,
  parseAdminUsersSearch,
  parseCanvasSearch,
  parseDeckSearch,
  parseEditorSearch,
  parseLibrarySearch,
  parseViewSearch,
  type AdminUsersSearchParams,
  type CanvasSearchParams,
  type DeckSearchParams,
  type EditorSearchParams,
  type LibrarySearchParams,
  type ViewSearchParams,
} from "./lib/route-search.ts";
import { ArtifactAccessGate } from "./access/access-gate.tsx";
import { prefetchDeck, prefetchDocument, prefetchScene } from "./access/artifact-loaders.ts";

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
  return (
    <ArtifactAccessGate key={artifactId} artifactId={artifactId}>
      <EditorPage artifactId={artifactId} />
    </ArtifactAccessGate>
  );
}

function CanvasRoute() {
  const { artifactId } = canvasRoute.useParams();
  const search = canvasRoute.useSearch();
  return (
    <ArtifactAccessGate key={artifactId} artifactId={artifactId}>
      <CanvasEditorPage artifactId={artifactId} route={canvasRouteOf(search)} />
    </ArtifactAccessGate>
  );
}

function DeckRoute() {
  const { artifactId } = deckRoute.useParams();
  const search = deckRoute.useSearch();
  return (
    <ArtifactAccessGate key={artifactId} artifactId={artifactId}>
      <DeckPage
        artifactId={artifactId}
        frame={search.frame ?? null}
        revision={search.revision ?? null}
        compare={search.compare ?? null}
      />
    </ArtifactAccessGate>
  );
}

function ViewRoute() {
  const { artifactId } = viewRoute.useParams();
  const search = viewRoute.useSearch();
  return (
    <ArtifactAccessGate key={artifactId} artifactId={artifactId}>
      <HtmlViewPage
        artifactId={artifactId}
        revision={search.revision ?? null}
        initialPlaying={search.view === "focus"}
      />
    </ArtifactAccessGate>
  );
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

const adminEmailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin/email",
  beforeLoad: requireSession,
  component: AdminEmailPage,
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
  loader: prefetchDocument,
  validateSearch: validateEditorSearch,
  component: EditorRoute,
});

const canvasRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/canvas/$artifactId",
  validateSearch: validateCanvasSearch,
  loader: prefetchScene,
  component: CanvasRoute,
});

const deckRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/deck/$artifactId",
  validateSearch: validateDeckSearch,
  loader: prefetchDeck,
  component: DeckRoute,
});

const viewRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/view/$artifactId",
  validateSearch: validateViewSearch,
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
  adminEmailRoute,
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
