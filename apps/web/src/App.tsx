import { Suspense, useEffect } from "react";
import { Navigate, Route, Routes, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api, getToken } from "./api";
import { useAuth } from "./auth";
import { LoadError } from "./components/shared";
import { lazyPage, preload } from "./lazyPage";
import { PENDING_CONNECT } from "./pendingConnect";

// Each page's code is its own file, so a first visit downloads only what it shows.
const Layout = lazyPage(() => import("./pages/Layout"));
const ListPage = lazyPage(() => import("./pages/ListPage"));
const MyTasksPage = lazyPage(() => import("./pages/MyTasksPage"));
const DashboardPage = lazyPage(() => import("./pages/DashboardPage"));
const UsagePage = lazyPage(() => import("./pages/UsagePage"));
const InboxPage = lazyPage(() => import("./pages/InboxPage"));
const DocsPage = lazyPage(() => import("./pages/DocsPage"));
const MembersPage = lazyPage(() => import("./pages/MembersPage"));
const AccountPage = lazyPage(() => import("./pages/AccountPage"));
const ArchivedPage = lazyPage(() => import("./pages/ArchivedPage"));
const AuthPage = lazyPage(() => import("./pages/AuthPage"));
const ForgotPasswordPage = lazyPage(() => import("./pages/ForgotPasswordPage"));
const ResetPasswordPage = lazyPage(() => import("./pages/ResetPasswordPage"));
const InvitePage = lazyPage(() => import("./pages/InvitePage"));
const ConnectPage = lazyPage(() => import("./pages/ConnectPage"));

const WORKSPACE_PAGES = { l: ListPage, my: MyTasksPage, dashboard: DashboardPage, usage: UsagePage, inbox: InboxPage, docs: DocsPage, members: MembersPage, account: AccountPage, archived: ArchivedPage };
// The page in the address bar starts downloading at once, while the account is still being loaded.
if (getToken()) {
  const page = /^\/w\/[^/]+\/([a-z]+)/.exec(location.pathname)?.[1] ?? (location.pathname === "/" ? "l" : "my");
  if (/^\/(w\/.*)?$/.test(location.pathname)) { preload(Layout); if (page in WORKSPACE_PAGES) preload(WORKSPACE_PAGES[page as keyof typeof WORKSPACE_PAGES]); }
} else preload(AuthPage);

function Home() {
  const { workspaces } = useAuth();
  const ws = workspaces[0];
  const tree = useQuery({ queryKey: ["tree", ws?.id], queryFn: () => api.tree(ws!.id), enabled: !!ws });
  // Someone who was connecting an app had to sign in first: take them back to the approval page.
  if (sessionStorage.getItem(PENDING_CONNECT)) return <Navigate to="/connect" replace />;
  if (!ws || tree.isLoading) return <Splash />;
  const first = tree.data?.spaces.flatMap((s) => s.lists)[0];
  return <Navigate to={first ? `/w/${ws.id}/l/${first.id}` : `/w/${ws.id}/my`} replace />;
}

function WorkspaceIndex() {
  const { wid } = useParams();
  return <Navigate to={`/w/${wid}/my`} replace />;
}

export const Splash = () => <div className="grid h-screen place-items-center text-slate-500">Loading…</div>;

export default function App() {
  const { signedIn, loading, loadError, reload } = useAuth();
  // Once the first screen is up, fetch the other pages quietly, so moving between them stays instant.
  const ready = signedIn && !loading;
  useEffect(() => {
    if (!ready) return;
    const t = setTimeout(() => Object.values(WORKSPACE_PAGES).forEach(preload), 3000);
    return () => clearTimeout(t);
  }, [ready]);
  return (
    <Suspense fallback={<Splash />}>
    <Routes>
      <Route path="/login" element={<AuthPage mode="login" />} />
      <Route path="/register" element={<AuthPage mode="register" />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/invite/:token" element={<InvitePage />} />
      <Route path="/connect" element={loading ? <Splash /> : <ConnectPage />} />
      {!signedIn ? (
        <Route path="*" element={<Navigate to="/login" replace />} />
      ) : loadError ? (
        <Route path="*" element={<div className="grid h-screen place-items-center p-4"><LoadError error={loadError} onRetry={reload} /></div>} />
      ) : loading ? (
        <Route path="*" element={<Splash />} />
      ) : (
        <>
          <Route path="/" element={<Home />} />
          <Route path="/w/:wid" element={<Layout />}>
            <Route index element={<WorkspaceIndex />} />
            <Route path="l/:lid" element={<ListPage />} />
            <Route path="my" element={<MyTasksPage />} />
            <Route path="inbox" element={<InboxPage />} />
            <Route path="account" element={<AccountPage />} />
            <Route path="archived" element={<ArchivedPage />} />
            <Route path="dashboard" element={<DashboardPage />} />
            <Route path="usage" element={<UsagePage />} />
            <Route path="docs" element={<DocsPage />} />
            <Route path="docs/:docId" element={<DocsPage />} />
            <Route path="members" element={<MembersPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </>
      )}
    </Routes>
    </Suspense>
  );
}
