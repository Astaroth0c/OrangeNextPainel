import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CircleArrowUp, Loader2 } from "lucide-react";
import { api } from "./api";
import { usePoll } from "./ui";

// top bar: a new NexPanel release (unless postponed with "Later") or an update in progress
export function UpdateBadge() {
  const [d, setD] = useState(null);
  const nav = useNavigate();
  const load = useCallback(() => api("/admin/update").then(setD).catch(() => {}), []);
  usePoll(load, 300000, [load]);
  useEffect(() => { window.addEventListener("np:update", load); return () => window.removeEventListener("np:update", load); }, [load]);
  const running = d?.job?.status === "running";
  if (!d || (!running && (!d.update_available || d.snoozed))) return null;
  return (
    <button type="button" onClick={() => nav("/updates")} data-testid="topbar-update-btn" title={running ? "Update in progress" : "A new version is available"}
      className="hidden sm:inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md text-xs font-semibold border transition-colors bg-blue-500/10 border-blue-500/30 text-blue-200 hover:bg-blue-500/20">
      {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CircleArrowUp className="w-3.5 h-3.5" />}
      <span data-testid="topbar-update-label">{running ? "Updating…" : `Update ${d.latest.version}`}</span>
    </button>
  );
}
