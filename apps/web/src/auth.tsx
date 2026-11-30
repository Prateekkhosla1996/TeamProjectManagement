import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { EmailMode, User, Workspace } from "@team-pm/shared";
import { api, getToken, setToken } from "./api";

interface AuthState {
  user: User | null;
  workspaces: Workspace[];
  email: { mode: EmailMode; available: boolean };
  loading: boolean;
  signedIn: boolean;
  signIn: (token: string) => Promise<void>;
  signOut: () => void;
}
const Ctx = createContext<AuthState>(null as never);
export const useAuth = () => useContext(Ctx);

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [token, setTok] = useState(getToken());
  const me = useQuery({ queryKey: ["me"], queryFn: api.me, enabled: !!token });

  const signOut = useCallback(() => {
    setToken(null);
    setTok(null);
    qc.clear();
  }, [qc]);

  useEffect(() => {
    window.addEventListener("teampm:signout", signOut);
    return () => window.removeEventListener("teampm:signout", signOut);
  }, [signOut]);

  const signIn = useCallback(async (t: string) => {
    setToken(t);
    setTok(t);
    await qc.invalidateQueries({ queryKey: ["me"] });
  }, [qc]);

  return (
    <Ctx.Provider
      value={{
        user: me.data?.user ?? null,
        workspaces: me.data?.workspaces ?? [],
        email: me.data?.email ?? { mode: "off", available: false },
        loading: !!token && me.isLoading,
        signedIn: !!token,
        signIn,
        signOut,
      }}
    >
      {children}
    </Ctx.Provider>
  );
}
