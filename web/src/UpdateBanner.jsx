import { useCallback, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { CircleArrowUp, Clock, Loader2, RefreshCw, Server } from "lucide-react";
import { api } from "./api";
import { Button, cx, usePoll, useToast } from "./ui";

// bar under the top bar of every admin page (it pushes the page down, never covers it): new release, update in
// progress, or servers left on an older version. "Later" only makes it smaller for a day.
export function UpdateBanner() {
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState(false);
  const nav = useNavigate();
  const toast = useToast();
  const { pathname } = useLocation();
  const running = d?.job?.status === "running";
  const load = useCallback(() => api("/admin/update").then(setD).catch(() => {}), []);
  usePoll(load, running ? 5000 : 120000, [load, running]);
  useEffect(() => {
    const vis = () => document.visibilityState === "visible" && load();
    window.addEventListener("np:update", load);
    document.addEventListener("visibilitychange", vis);
    return () => { window.removeEventListener("np:update", load); document.removeEventListener("visibilitychange", vis); };
  }, [load]);
  if (!d || pathname === "/updates") return null;
  const behind = !d.update_available && d.servers_behind > 0;
  if (!running && !d.update_available && !behind) return null;
  const small = !running && d.snoozed;
  const later = () => {
    setBusy(true);
    api("/admin/update/later", { method: "POST" }).then((x) => { setD(x); toast("Reminder made smaller until tomorrow"); })
      .catch((e) => toast(e.message, "err")).finally(() => setBusy(false));
  };
  const Icon = running ? Loader2 : behind ? Server : CircleArrowUp;
  return (
    <div className={cx("shrink-0 border-b border-orange-500/30 bg-orange-500/10 px-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-orange-100", small ? "py-1" : "py-2")}
      data-testid="update-banner" data-state={running ? "running" : behind ? "servers" : small ? "snoozed" : "available"}>
      <Icon className={cx("w-4 h-4 text-orange-300 shrink-0", running && "animate-spin")} />
      <span className="flex-1 min-w-[180px]" data-testid="update-banner-text">
        {running ? <>Atualizar o NexPanel <b>{d.job.version}</b> in progress: servers are updated one at a time.</>
          : behind ? <><b>{d.servers_behind}</b> server(s) still run an older version than the panel ({d.current}).</>
            : <>NexPanel <b>{d.latest.version}</b> is available (installed: {d.current}).</>}
      </span>
      <div className="flex gap-2">
        <Button variant={small ? undefined : "primary"} className={small ? "h-6 px-2" : undefined} icon={running ? null : CircleArrowUp} onClick={() => nav("/updates")} data-testid="update-banner-open-btn">
          {running ? "Follow the update" : behind ? "Update the servers" : small ? "Update" : "See what's new and update"}
        </Button>
        {!running && !behind && !small && <Button icon={Clock} loading={busy} onClick={later} data-testid="update-banner-later-btn">Depois</Button>}
      </div>
    </div>
  );
}

// the panel was updated while this tab was open: the page still runs the previous interface until it is reloaded
export function ReloadBar({ info }) {
  if (!info.version || !info.ui_version || info.version === info.ui_version) return null;
  return (
    <div className="shrink-0 border-b border-emerald-500/30 bg-emerald-500/10 px-4 py-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-emerald-100" data-testid="reload-bar">
      <RefreshCw className="w-4 h-4 text-emerald-300 shrink-0" />
      <span className="flex-1 min-w-[180px]" data-testid="reload-bar-text">O NexPanel foi atualizado para <b>v{info.version}</b>: reload the page to use the new version (this page still runs v{info.ui_version}).</span>
      <Button variant="primary" icon={RefreshCw} onClick={() => window.location.reload()} data-testid="reload-bar-btn">Recarregar</Button>
    </div>
  );
}
