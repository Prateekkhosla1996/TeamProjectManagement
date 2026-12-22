import { Navigate, Route, Routes, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { useAuth } from "./auth";
import { LoadError } from "./components/shared";
import AccountPage from "./pages/AccountPage";
import ConnectPage, { PENDING_CONNECT } from "./pages/ConnectPage";
import ArchivedPage from "./pages/ArchivedPage";
import DashboardPage from "./pages/DashboardPage";
import DocsPage from "./pages/DocsPage";
import AuthPage from "./pages/AuthPage";
import ForgotPasswordPage from "./pages/ForgotPasswordPage";
import ResetPasswordPage from "./pages/ResetPasswordPage";
import InboxPage from "./pages/InboxPage";
import InvitePage from "./pages/InvitePage";
import Layout from "./pages/Layout";
import ListPage from "./pages/ListPage";
import MembersPage from "./pages/MembersPage";
import MyTasksPage from "./pages/MyTasksPage";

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
  return (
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
            <Route path="docs" element={<DocsPage />} />
            <Route path="docs/:docId" element={<DocsPage />} />
            <Route path="members" element={<MembersPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </>
      )}
    </Routes>
  );
}
