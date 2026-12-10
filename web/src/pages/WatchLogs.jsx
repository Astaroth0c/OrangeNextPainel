import { RotateCcw } from "lucide-react";
import { api, fmt } from "../api";
import ResourcePage from "../Resource";
import { Button, Go, IconBtn, Status } from "../ui";

// XC_VM "Watch Folder Output": the last result of every file
export const RESULTS = {
  imported: ["done", "Added"], linked: ["done", "Linked"], upgraded: ["done", "Upgraded"], duplicate: ["pending", "Duplicar"],
  no_match: ["trial", "Sem correspondência no TMDB"], no_category: ["trial", "Sem categoria"], writing: ["connecting", "Copying"],
  incomplete: ["trial", "Incomplete"], broken: ["failed", "Unreadable"], failed: ["failed", "Falhou"], deleted: ["disabled", "Removed"],
  removed: ["disabled", "Deleted in the panel"],
};
const STATUS_OPTS = Object.entries(RESULTS).map(([value, [, label]]) => ({ value, label }));
const itemLink = (r) => (r.kind === "movie" ? `/movies?open=${r.item_id}` : `/series?q=${encodeURIComponent((r.title || "").replace(/ S\d+E\d+$/, ""))}`);

export function WatchLogs({ folderId }) {
  const retry = async (r, ctx) => {
    try {
      await api(`/admin/watch_logs/${r.id}`, { method: "DELETE" });
      await api(`/admin/watch_folders/${r.folder_id}/scan`, { method: "POST" });
      ctx.toast("Tried again: the folder is being scanned"); setTimeout(ctx.reload, 4000);
    } catch (e) { ctx.toast(e.message, "err"); }
  };
  const clear = async (ctx) => {
    try { const r = await api("/admin/watch_logs/clear", { method: "POST", body: { folder_id: folderId || 0 } }); ctx.toast(`${r.deleted} result(s) cleared`); ctx.reload(); } catch (e) { ctx.toast(e.message, "err"); }
  };
  return (
    <ResourcePage compact testid="watch-logs" title="Resultados" sub="Last result of every file found. Files that gave nothing are tried again when they change, or every 6 hours. Items deleted in the panel are not added again (their file is kept): Limpar resultados keeps them, use Add again on the row."
      endpoint="/admin/watch_logs" canCreate={false} canEdit={false} bulk={["delete"]} urlKeys={["folder_id"]}
      header={(ctx) => <Button onClick={() => clear(ctx)} data-testid="watch-logs-clear-btn">Limpar resultados</Button>}
      filters={[
        { key: "folder_id", label: "Todas as pastas", type: "lookup", endpoint: "/admin/watch_folders" },
        { key: "status", label: "Todos os resultados", options: STATUS_OPTS },
        { key: "kind", label: "Todos os tipos", options: [{ value: "movie", label: "Filmes" }, { value: "series", label: "Séries" }] },
      ]}
      columns={[
        { key: "status", label: "Result", render: (r) => <Status value={(RESULTS[r.status] || ["idle"])[0]} label={(RESULTS[r.status] || [, r.status])[1]} testid={`wl-status-${r.id}`} /> },
        { key: "title", label: "Título", className: "max-w-[240px] truncate", render: (r) => (r.item_id
          ? <Go to={itemLink(r)} testid={`wl-item-${r.id}`} className="text-orange-300">{r.title || `#${r.item_id}`}</Go>
          : <span className="text-slate-300">{r.title || "—"}</span>) },
        { key: "path", label: "File", className: "max-w-[320px] truncate", render: (r) => <span className="font-mono text-[11px] text-slate-400" title={r.path} data-testid={`wl-path-${r.id}`}>{r.path.split("/").pop()}</span> },
        { key: "container", label: "Formato", render: (r) => <span className="font-mono uppercase text-[11px] text-slate-400" data-testid={`wl-format-${r.id}`}>{r.container || "—"}</span> },
        { key: "size", label: "Tamanho", render: (r) => <span className="font-mono text-[11px] text-slate-400">{r.size ? fmt.bytes(r.size) : "—"}</span> },
        { key: "detail", label: "Detail", className: "max-w-[280px] truncate", render: (r) => <span className="text-[11px] text-slate-400" title={r.detail} data-testid={`wl-detail-${r.id}`}>{r.detail || "—"}</span> },
        { key: "folder_name", label: "Pasta", render: (r) => <span className="text-[11px] text-slate-400">{r.folder_name}</span> },
        { key: "updated_at", label: "Quando", render: (r) => <span className="font-mono text-[11px] text-slate-400">{fmt.dateTime(r.updated_at)}</span> },
      ]}
      rowActions={(r, ctx) => <IconBtn icon={RotateCcw} title={r.status === "removed" ? "Add again (deleted in the panel, the file was kept)" : "Try again now"} data-testid={`wl-retry-${r.id}`} onClick={() => retry(r, ctx)} />}
    />
  );
}
