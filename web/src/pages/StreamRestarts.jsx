import { useEffect, useState } from "react";
import { api, fmt } from "../api";
import { Modal, Select, Status, cx } from "../ui";
import { Run, Safe, useHook } from "../panelHooks";

export const RESTART_WINDOWS = [["1h", "last hour"], ["24h", "last 24 h"], ["7d", "last 7 days"]];
const KIND = { restart: ["Restart", "bg-rose-500/15 text-rose-300"], fail: ["Failed", "bg-amber-500/15 text-amber-300"], switch: ["Switch", "bg-orange-500/15 text-orange-300"] };

// Online: restarts (or failed attempts) of the last hours only: 0 green, 1 yellow, 2 orange (Settings > Streaming)
export const onlineLevel = (r) => {
  const n = Math.max(r.recent_restarts || 0, r.recent_failures || 0);
  return n >= (r.online_orange || 5) ? 2 : n >= (r.online_yellow || 2) ? 1 : 0;
};

// Restarts column: count of the window: 0 fine, 1 from half the problem level, 2 at the problem level
export const restartLevel = (r) => {
  const w = r.restart_warn || 10;
  const n = Math.max(r.restarts || 0, r.failures || 0);
  return n >= w ? 2 : n >= w / 2 ? 1 : 0;
};
const TONE = ["", "text-yellow-300", "text-orange-400"];
const ONLINE = ["online", "online_warn", "online_bad"];

// Live streams > Status: the panel's, or a module's (module API 3, window.NexPanel.ui.streamStatus; the panel's if it fails)
export function StreamStatus(p) {
  const h = useHook("streamStatus");
  const own = <OwnStatus {...p} />;
  if (!h) return own;
  const ctx = { row: p.r, value: p.value, onOpen: p.onOpen, level: p.value === "online" ? onlineLevel(p.r) : 0, own };
  return <Safe id={h.id} what="Status" fallback={own}><Run fn={h.fn} ctx={ctx} /></Safe>;
}

// Online in green, yellow or orange with the restarts of the last hours, so problem channels show at a glance
function OwnStatus({ r, value, onOpen }) {
  const online = value === "online";
  const lv = online ? onlineLevel(r) : 0;
  const badge = <Status value={online ? ONLINE[lv] : value} label={online ? "online" : undefined} testid={`stream-status-${r.id}`} />;
  if (!online || !(r.restarts || r.failures)) return badge;
  return (
    <button type="button" onClick={() => onOpen(r)} data-level={lv} data-testid={`stream-status-btn-${r.id}`} className="hover:opacity-80 transition-opacity"
      title={`Last ${r.online_hours || 3} h: ${r.recent_restarts || 0} restarts, ${r.recent_failures || 0} failed connection attempts (${r.restarts || 0} and ${r.failures || 0} over the Restarts window). Click for the details`}>{badge}</button>
  );
}

// Live streams > Restarts column: count over the chosen window, same colours as Online
export function RestartCount({ r, onOpen }) {
  const lv = restartLevel(r);
  const tone = lv ? TONE[lv] : r.restarts ? "text-slate-300" : "text-slate-600";
  return (
    <button type="button" onClick={() => onOpen(r)} className={cx("font-mono text-xs hover:underline", tone)} data-testid={`stream-restarts-${r.id}`}
      title={`${r.restarts} restarts, ${r.failures} failed connection attempts. Click for the details`}>
      {r.restarts ?? 0}{r.failures ? <span className="ml-1 text-[10px] text-amber-400/80" data-testid={`stream-failures-${r.id}`}>+{r.failures}✕</span> : null}
    </button>
  );
}

export function RestartWindow({ value, onChange }) {
  return (
    <div className="w-48">
      <Select value={value} onChange={(e) => onChange(e.target.value)} data-testid="restart-window-select" title="Reinícios contados em"
        placeholder="Reinícios: padrão do painel" options={RESTART_WINDOWS.map(([k, l]) => ({ value: k, label: `Restarts: ${l}` }))} />
    </div>
  );
}

export function RestartDetails({ stream, window: w0, onClose }) {
  const [w, setW] = useState(w0 || "24h");
  const [d, setD] = useState(null);
  useEffect(() => { if (stream) setW(w0 || "24h"); }, [stream, w0]);
  useEffect(() => {
    if (!stream) return;
    setD(null);
    api(`/admin/streams/${stream.id}/restarts`, { query: { restarts_window: w } }).then(setD).catch(() => setD({ servers: [], events: [] }));
  }, [stream, w]);
  return (
    <Modal open={!!stream} onClose={onClose} wide title={`Restarts · ${stream?.name || ""}`} testid="restart-details-modal">
      <div className="flex items-center gap-2 mb-3">
        {RESTART_WINDOWS.map(([k, l]) => (
          <button key={k} type="button" onClick={() => setW(k)} data-testid={`restart-details-window-${k}`}
            className={cx("h-7 px-2.5 rounded text-[11px] border", w === k ? "border-orange-500/50 text-orange-200 bg-orange-600/15" : "border-white/10 text-slate-400 hover:text-slate-200")}>{l}</button>
        ))}
      </div>
      {!d ? <p className="text-xs text-slate-500 p-4">Carregando…</p> : (
        <>
          <table className="w-full text-xs mb-4" data-testid="restart-details-servers">
            <thead><tr className="text-left text-slate-500"><th className="py-1">Servidor</th><th>Reinícios</th><th>Tentativas falhas</th><th>Trocas de fonte</th><th>Último reinício</th></tr></thead>
            <tbody>
              {d.servers.length ? d.servers.map((s) => (
                <tr key={s.server} className="border-t border-white/5"><td className="py-1.5">{s.server}</td><td className="font-mono text-rose-300">{s.restarts}</td>
                  <td className="font-mono text-amber-300">{s.failures}</td><td className="font-mono text-orange-300">{s.switches}</td><td className="font-mono text-slate-400">{s.last_restart ? fmt.dateTime(s.last_restart) : "—"}</td></tr>
              )) : <tr><td colSpan={5} className="py-3 text-slate-500" data-testid="restart-details-none">Nenhum reinício, falha ou troca de fonte neste período.</td></tr>}
            </tbody>
          </table>
          {d.events.length > 0 && (
            <div className="max-h-[45vh] overflow-y-auto overscroll-contain rounded border border-white/10" data-testid="restart-details-events">
              {d.events.map((e, i) => (
                <div key={i} className="flex items-start gap-2 px-2 py-1.5 border-b border-white/5 text-[11px]">
                  <span className="font-mono text-slate-500 shrink-0 w-32">{fmt.dateTime(e.created_at)}</span>
                  <span className={cx("px-1.5 rounded text-[10px] font-semibold shrink-0", KIND[e.kind]?.[1])}>{KIND[e.kind]?.[0] || e.kind}</span>
                  <span className="text-slate-400 shrink-0">{e.server}</span>
                  <span className="text-slate-300 break-all">{e.message}</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
