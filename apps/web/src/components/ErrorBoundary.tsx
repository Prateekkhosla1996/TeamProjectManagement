import { Component, type ReactNode } from "react";

/** Catches render crashes so one bad screen never leaves the team staring at a blank page. */
export default class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error) { console.error("UI crashed:", error); }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" className="grid min-h-screen place-items-center p-6">
        <div className="max-w-md rounded-panel border border-outline-variant bg-surface-container-lowest p-6 text-center shadow-sm ">
          <h1 className="text-lg font-semibold">Something went wrong</h1>
          <p className="mt-2 text-sm text-slate-600">The page hit an unexpected error. Your data is safe. Reload to continue.</p>
          <button className="btn-primary mt-4" onClick={() => location.reload()}>Reload</button>
        </div>
      </div>
    );
  }
}
