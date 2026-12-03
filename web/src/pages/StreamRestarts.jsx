import { useEffect, useState } from "react";
import { api, fmt } from "../api";
import { Modal, Select, cx } from "../ui";

export const RESTART_WINDOWS = [["1h", "last hour"], ["24h", "last 24 h"], ["7d", "last 7 days"]];
const KIND = { restart: ["Restart", "bg-rose-500/15 text-rose-300"], fail: ["Failed", "bg-amber-500/15 text-amber-300"], switch: ["Switch", "bg-blue-500/15 text-blue-300"] };

// Live streams > Restarts column: count over the chosen window, red at the warning level of Settings > Streaming
export function RestartCount({ r, onOpen }) {
  const w = r.restart_warn || 10;
  const tone = r.restarts >= w || r.failures >= w ? "text-rose-300" : r.restarts >= w / 2 || r.failures >= w / 2 ? "text-amber-300" : r.restarts ? "text-slate-300" : "text-slate-600";
  return (
    <button type="button" onClick={() => onOpen(r)} className={cx("font-mono text-xs hover:underline", tone)} data-testid={`stream-restarts-${r.id}`}
      title={`${r.restarts} restarts, ${r.failures} failed connection attempts. Click for the details`}>
      {r.restarts ?? 0}{r.failures ? <span className="ml-1 text-[10px] text-amber-400/80" data-testid={`stream-failures-${r.id}`}>+{r.failures}✕</span> : null}
    </button>
  );
}

export function RestartWindow({ value, onChange }) {
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} className="w-44" data-testid="restart-window-select" title="Restarts counted over"
      placeholder="Restarts: panel default" options={RESTART_WINDOWS.map(([k, l]) => ({ value: k, label: `Restarts: ${l}` }))} />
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
            className={cx("h-7 px-2.5 rounded text-[11px] border", w === k ? "border-blue-500/50 text-blue-200 bg-blue-600/15" : "border-white/10 text-slate-400 hover:text-slate-200")}>{l}</button>
        ))}
      </div>
      {!d ? <p className="text-xs text-slate-500 p-4">Loading…</p> : (
        <>
          <table className="w-full text-xs mb-4" data-testid="restart-details-servers">
            <thead><tr className="text-left text-slate-500"><th className="py-1">Server</th><th>Restarts</th><th>Failed attempts</th><th>Source switches</th><th>Last restart</th></tr></thead>
            <tbody>
              {d.servers.length ? d.servers.map((s) => (
                <tr key={s.server} className="border-t border-white/5"><td className="py-1.5">{s.server}</td><td className="font-mono text-rose-300">{s.restarts}</td>
                  <td className="font-mono text-amber-300">{s.failures}</td><td className="font-mono text-blue-300">{s.switches}</td><td className="font-mono text-slate-400">{s.last_restart ? fmt.dateTime(s.last_restart) : "—"}</td></tr>
              )) : <tr><td colSpan={5} className="py-3 text-slate-500" data-testid="restart-details-none">No restart, failure or source switch in this period.</td></tr>}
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
