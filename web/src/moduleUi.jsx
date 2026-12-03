import { useEffect, useState } from "react";
import { Puzzle } from "lucide-react";
import { api } from "./api";
import { useAuth } from "./App";
import { can } from "./perms";
import { Button, Card, IconBtn, Modal, useToast } from "./ui";

// what the running modules add to the admin pages (module.json "ui"): loaded once, again after a change on the Modules page
let cache = null;
window.addEventListener("np-modules", () => { cache = null; });

export function useModuleUi() {
  const { user } = useAuth();
  const ok = user?.role === "admin" && can(user, "modules");
  const [ui, setUi] = useState([]);
  useEffect(() => {
    if (!ok) return undefined;
    let live = true;
    const load = () => {
      cache = cache || api("/admin/modules/ui").catch(() => []);
      cache.then((l) => live && setUi(Array.isArray(l) ? l : []));
    };
    load();
    window.addEventListener("np-modules", load);
    return () => { live = false; window.removeEventListener("np-modules", load); };
  }, [ok]);
  return ui;
}

// a module page shown inside the panel; "reseller" pages only for the modules that give them to resellers
export function ModuleView({ id, path = "/", area = "admin", query, height, className, testid = "module-view" }) {
  const [t, setT] = useState(null);
  useEffect(() => { setT(null); api(`/${area}/modules/${id}/frame`).then((d) => setT(d.ticket)).catch(() => setT("")); }, [id, area]);
  if (!t) return <p className="p-4 text-xs text-slate-500" data-testid={`${testid}-loading`}>{t === "" ? "This module cannot be opened." : "Loading…"}</p>;
  const qs = query ? `?${new URLSearchParams(query)}` : "";
  return (
    <iframe title={id} data-testid={testid} style={height ? { height } : undefined}
      src={`/modules/${id}/index.html?np_ticket=${encodeURIComponent(t)}${area === "reseller" ? "&np_area=reseller" : ""}#${path}${qs}`}
      className={className || "w-full block bg-[#0b0f17]"} />
  );
}

// Dashboard: the modules' widgets
export function ModuleWidgets() {
  const ws = useModuleUi().flatMap((m) => m.widgets.map((w, i) => ({ ...w, id: m.id, module: m.module, key: `${m.id}-${i}` })));
  if (!ws.length) return null;
  return (
    <div className="grid gap-4 lg:grid-cols-2" data-testid="module-widgets">
      {ws.map((w) => (
        <Card key={w.key} className={w.wide ? "lg:col-span-2 overflow-hidden" : "overflow-hidden"} data-testid={`module-widget-${w.key}`}>
          <div className="flex items-center gap-2 px-4 h-10 border-b border-white/10 text-xs font-medium text-slate-300">
            <Puzzle className="w-3.5 h-3.5 text-slate-500" />{w.label}<span className="text-slate-600 font-normal">· {w.module}</span>
          </div>
          <ModuleView id={w.id} path={w.path} height={w.height} testid={`module-widget-frame-${w.key}`} />
        </Card>
      ))}
    </div>
  );
}

// lists (Lines, Live Streams, Movies…): the modules' buttons on each row / for the ticked rows, their tabs in the edit window
export function useModuleActions(endpoint, reload) {
  const toast = useToast();
  const on = endpoint?.startsWith("/admin/") ? endpoint.split("/")[2] : null;
  const ui = useModuleUi();
  const [open, setOpen] = useState(null);
  const buttons = on ? ui.flatMap((m) => m.buttons.map((b, i) => ({ ...b, id: m.id, module: m.module, key: `${m.id}-${i}` })).filter((b) => b.on === on)) : [];
  const tabs = on ? ui.flatMap((m) => m.tabs.map((t, i) => ({ ...t, id: m.id, key: `mod:${m.id}:${i}` })).filter((t) => t.on === on)) : [];
  const run = async (b, ids) => {
    try {
      const r = await api(`/admin/modules/${b.id}/api${b.path}`, { method: "POST", body: { on, ids } });
      if (r?.message) toast(r.message, r.ok === false ? "err" : undefined);
      else if (!r?.open) toast(`${b.label}: done`);
      if (r?.open) setOpen({ id: b.id, path: r.open, label: b.label });
      if (r?.reload) reload?.();
    } catch (e) { toast(e.message, "err"); }
  };
  const rowButtons = (r) => buttons.map((b) => (
    <IconBtn key={b.key} icon={Puzzle} title={`${b.label} (${b.module})`} data-testid={`module-btn-${b.key}-${r.id}`} onClick={() => run(b, [r.id])} />
  ));
  const bulkButtons = (sel) => buttons.filter((b) => b.bulk).map((b) => (
    <Button key={b.key} icon={Puzzle} data-testid={`module-bulk-${b.key}`} onClick={() => run(b, sel)}>{b.label}</Button>
  ));
  const modal = (
    <Modal open={!!open} onClose={() => setOpen(null)} title={open?.label} wide testid="module-open-modal">
      {open && <ModuleView id={open.id} path={open.path} height={480} testid="module-open-frame" />}
    </Modal>
  );
  return { on, tabs, rowButtons, bulkButtons, modal };
}
