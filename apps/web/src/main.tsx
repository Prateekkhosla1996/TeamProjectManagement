import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "./App";
import { isConnectionError } from "./api";
import { AuthProvider } from "./auth";
import { isLiveQuery } from "./live";
import ErrorBoundary from "./components/ErrorBoundary";
import "./index.css";
import { initTheme } from "./theme";

initTheme();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      // Only a dropped connection is tried again (twice). Real errors from the server are shown straight away.
      retry: (failures, e) => failures < 2 && isConnectionError(e),
      // Live updates already keep most screens current (see live.ts); only the rest reload when the tab is opened again.
      refetchOnWindowFocus: (q) => !isLiveQuery(q.queryKey),
    },
  },
});

// Shown on every page and kept current by live updates, so moving between pages need not load them again each time.
for (const key of ["tree", "tags", "members", "notifications"]) queryClient.setQueryDefaults([key], { staleTime: 60_000 });

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ErrorBoundary>
          <AuthProvider>
            <App />
          </AuthProvider>
        </ErrorBoundary>
      </BrowserRouter>
    </QueryClientProvider>
  </React.StrictMode>,
);
