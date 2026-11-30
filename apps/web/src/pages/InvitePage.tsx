import { useEffect, useState } from "react";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { useAuth } from "../auth";

export default function InvitePage() {
  const { token = "" } = useParams();
  const { signedIn } = useAuth();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [error, setError] = useState("");

  useEffect(() => {
    if (!signedIn) return;
    api.acceptInvite(token)
      .then(async (r) => {
        await qc.invalidateQueries({ queryKey: ["me"] });
        nav(`/w/${r.workspaceId}/my`, { replace: true });
      })
      .catch((e) => setError(e.message));
  }, [signedIn, token, nav, qc]);

  if (!signedIn) return <Navigate to={`/register?invite=${token}`} replace />;
  return <div className="grid h-screen place-items-center">{error ? <p className="text-red-600">{error}</p> : <p className="text-slate-500">Joining workspace…</p>}</div>;
}
