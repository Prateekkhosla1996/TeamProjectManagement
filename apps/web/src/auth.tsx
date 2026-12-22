import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { EmailMode, OnboardingState, User, Workspace } from "@team-pm/shared";
import { api, getToken, setToken } from "./api";
import { refreshSubscription, stopOnThisDevice } from "./push";

interface AuthState {
  user: User | null;
  workspaces: Workspace[];
  email: { mode: EmailMode; available: boolean };
  onboarding: OnboardingState;
  loading: boolean;
  /** Set when the account could not be loaded at all (not when a later refresh fails). */
  loadError: Error | null;
  reload: () => void;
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

  // The session ended (expired or ended elsewhere): forget it on this device. Push stays on, for when they sign back in.
  const clear = useCallback(() => {
    setToken(null);
    setTok(null);
    qc.clear();
  }, [qc]);
  // Signing out on purpose also stops push on this device, so their tasks no longer show up here.
  const signOut = useCallback(() => {
    void stopOnThisDevice();
    clear();
  }, [clear]);

  useEffect(() => {
    window.addEventListener("teampm:signout", clear);
    return () => window.removeEventListener("teampm:signout", clear);
  }, [clear]);

  // When someone is signed in and this browser already has push on, make sure it is on for them.
  const userId = me.data?.user?.id;
  useEffect(() => { if (userId) void refreshSubscription(); }, [userId]);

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
        // Until /me arrives, assume "already seen" so nothing flashes on screen.
        onboarding: me.data?.onboarding ?? { tourSeen: true, checklistHidden: true },
        loading: !!token && me.isPending,
        loadError: token && !me.data ? me.error : null,
        reload: () => void me.refetch(),
        signedIn: !!token,
        signIn,
        signOut,
      }}
    >
      {children}
    </Ctx.Provider>
  );
}
