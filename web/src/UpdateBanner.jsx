import { useCallback, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { CircleArrowUp, Clock, Loader2 } from "lucide-react";
import { api } from "./api";
import { Button, usePoll, useToast } from "./ui";

// notice at the top of every page: a new NexPanel release (until "Later") or an update in progress
export function UpdateBanner() {
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();
  const toast = useToast();
  const { pathname } = useLocation();
  const running = d?.job?.status === "running";
  const load = useCallback(() => api("/admin/update").then(setD).catch(() => {}), []);
  usePoll(load, running ? 5000 : 300000, [load, running]);
  useEffect(() => { window.addEventListener("np:update", load); return () => window.removeEventListener("np:update", load); }, [load]);
  if (!d || pathname === "/updates" || (!running && (!d.update_available || d.snoozed))) return null;
  const later = () => {
    setBusy(true);
    api("/admin/update/later", { method: "POST" }).then((x) => { setD(x); toast("We'll remind you tomorrow"); })
      .catch((e) => toast(e.message, "err")).finally(() => setBusy(false));
  };
  return (
    <div className="rise border-b border-blue-500/30 bg-blue-500/10 px-4 py-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-blue-100" data-testid="update-banner">
      {running ? <Loader2 className="w-4 h-4 animate-spin text-blue-300 shrink-0" /> : <CircleArrowUp className="w-4 h-4 text-blue-300 shrink-0" />}
      <span className="flex-1 min-w-[180px]" data-testid="update-banner-text">
        {running ? <>Update to NexPanel <b>{d.job.version}</b> in progress: servers are updated one at a time.</>
          : <>NexPanel <b>{d.latest.version}</b> is available (installed: {d.current}).</>}
      </span>
      <div className="flex gap-2">
        <Button variant="primary" icon={running ? null : CircleArrowUp} onClick={() => nav("/updates")} data-testid="update-banner-open-btn">
          {running ? "Follow the update" : "See what's new and update"}
        </Button>
        {!running && <Button icon={Clock} loading={busy} onClick={later} data-testid="update-banner-later-btn">Later</Button>}
      </div>
    </div>
  );
}
