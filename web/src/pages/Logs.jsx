import { useEffect, useState } from "react";
import { Search, X } from "lucide-react";
import { api, fmt } from "../api";
import { DataTable, useLookups } from "../Resource";
import { FilterControl, Pager } from "../Filters";
import { Button, Card, Go, Input, PageHead, cx } from "../ui";
import { useUrlTab } from "../urlAction";

const TARGET = { lines: "lines", streams: "streams", movies: "movies", series: "series", categories: "categories", bouquets: "bouquets", packages: "packages",
  resellers: "resellers", reseller: "resellers", proxies: "proxies", epg_sources: "epg", stream: "streams", servers: "servers", servers_: "servers" };
const targetLink = (r) => {
  const p = TARGET[r.target_type];
  if (!p || !r.target_id || r.action === "delete") return null;
  return ["epg", "servers", "bouquets"].includes(p) ? `/${p}` : `/${p}?open=${r.target_id}`;
};

const details = (d) => {
  const s = Object.entries(d || {}).map(([k, v]) => `${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`).join(" · ");
  return s.length > 120 ? s.slice(0, 120) + "…" : s;
};

export const activityCols = [
  { key: "created_at", label: "Hora", render: (r) => <span className="font-mono text-slate-400">{fmt.dateTime(r.created_at)}</span> },
  { key: "actor_name", label: "Por", render: (r) => <span className="font-mono text-orange-300">{r.actor_name || "system"}</span> },
  { key: "action", label: "Ação", render: (r) => <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-200">{r.action}</span> },
  { key: "target", label: "Target", render: (r) => <Go to={targetLink(r)} testid={`log-target-${r.id}`} className="text-slate-400">{r.target_type}{r.target_id ? ` #${r.target_id}` : ""}</Go> },
  { key: "details", label: "Detalhes", className: "max-w-[420px] truncate", render: (r) => <span className="font-mono text-[11px] text-slate-500" title={JSON.stringify(r.details)}>{details(r.details)}</span> },
  { key: "ip", label: "IP", render: (r) => <span className="font-mono text-slate-500">{r.ip}</span> },
];

export const creditCols = (showReseller, linked = true) => [
  { key: "created_at", label: "Hora", render: (r) => <span className="font-mono text-slate-400">{fmt.dateTime(r.created_at)}</span> },
  ...(showReseller ? [{ key: "reseller", label: "Revendedor", render: (r) => <Go to={linked ? `/resellers?open=${r.reseller_id}` : null} testid={`ledger-reseller-${r.id}`} className="font-mono text-orange-300">{r.reseller}</Go> }] : []),
  { key: "delta", label: "Change", render: (r) => <span className={cx("font-mono font-semibold", Number(r.delta) >= 0 ? "text-emerald-300" : "text-rose-300")}>{Number(r.delta) >= 0 ? "+" : ""}{fmt.credits(r.delta)}</span> },
  { key: "balance_after", label: "Saldo", render: (r) => <span className="font-mono">{fmt.credits(r.balance_after)}</span> },
  { key: "reason", label: "Motivo", render: (r) => <span className="text-slate-300">{r.reason}</span> },
];

export const connCols = (linked) => [
    { key: "ended_at", label: "Ended", render: (r) => <span className="font-mono text-slate-400">{fmt.dateTime(r.ended_at)}</span> },
    { key: "username", label: "Linha", render: (r) => <Go to={linked && r.username ? `/lines?open=${r.line_id}` : null} testid={`connlog-line-${r.id}`} className="font-mono text-orange-300">{r.username || `#${r.line_id}`}</Go> },
    { key: "content_name", label: "Watched", render: (r) => <span><span className="text-[10px] uppercase tracking-wider text-slate-500 mr-1.5">{r.kind}</span>
      <Go to={!linked ? null : r.kind === "live" ? `/streams?open=${r.content_id}` : r.kind === "movie" ? `/movies?open=${r.content_id}` : null} testid={`connlog-content-${r.id}`}>{r.content_name}</Go></span> },
    { key: "duration_s", label: "Duração", render: (r) => <span className="font-mono">{fmt.dur(r.duration_s)}</span> },
    { key: "ip", label: "IP", render: (r) => <span><span className="font-mono text-slate-400">{r.ip}</span>{(r.cc || r.isp) && <span className="block text-[10px] text-slate-500" data-testid={`connlog-net-${r.id}`}>{[r.cc, r.isp].filter(Boolean).join(" · ")}</span>}</span> },
    { key: "server_name", label: "Servidor", render: (r) => <span className="font-mono text-[11px] text-slate-500">{r.server_name || "—"}</span> },
    { key: "reason", label: "End", render: (r) => <span className={cx("text-[11px] font-mono", r.reason === "killed" ? "text-rose-300" : "text-slate-500")}>{r.reason}</span> },
    { key: "ua", label: "Player", className: "max-w-[220px] truncate", render: (r) => <span title={r.ua} className="text-slate-500">{r.ua || "—"}</span> },
];

const TABS = {
  activity: ["Activity", activityCols],
  streams: ["Stream errors", [
    { key: "created_at", label: "Hora", render: (r) => <span className="font-mono text-slate-400">{fmt.dateTime(r.created_at)}</span> },
    { key: "stream_name", label: "Stream", render: (r) => <Go to={r.stream_name ? `/streams?open=${r.stream_id}` : null} testid={`log-stream-${r.id}`} className="font-medium">{r.stream_name || `#${r.stream_id}`}</Go> },
    { key: "level", label: "Level", render: (r) => <span className={cx("text-[11px] font-mono uppercase", r.level === "error" ? "text-rose-300" : r.level === "warn" ? "text-amber-300" : "text-slate-400")}>{r.level}</span> },
    { key: "server_name", label: "Servidor", render: (r) => <span className="font-mono text-[11px] text-slate-500">{r.server_name || "—"}</span> },
    { key: "message", label: "Mensagem", className: "max-w-[600px] truncate", render: (r) => <span className="font-mono text-[11px] text-slate-300" title={r.message}>{r.message}</span> },
  ]],
  connections: ["Connection history", connCols(true)],
  credits: ["Credit ledger", creditCols(true)],
};

// one log with XUI filters (dates, user, line, channel, server, action…), search and "Show N entries"
export function LogTable({ base, kind, columns, filters = [], lookups, testid }) {
  const [q, setQ] = useState("");
  const [fv, setFv] = useState({});
  const [page, setPage] = useState(1);
  const [per, setPer] = useState(50);
  const [data, setData] = useState({ rows: [], total: 0 });
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    setLoading(true);
    const query = { q, page, per_page: per, ...Object.fromEntries(Object.entries(fv).filter(([, v]) => v)) };
    const t = setTimeout(() => api(`${base}/${kind}`, { query }).then(setData).catch(() => {}).finally(() => setLoading(false)), 200);
    return () => clearTimeout(t);
  }, [base, kind, q, fv, page, per]);
  const set = (x) => { setFv({ ...fv, ...x }); setPage(1); };
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 p-3 border-b border-white/10">
        <div className="relative w-full sm:w-56">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-500" />
          <Input data-testid={`${testid}-search-input`} placeholder="Buscar…" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} className="pl-8" />
        </div>
        {filters.map((f) => <FilterControl key={f.key} f={f} fv={fv} set={set} lookups={lookups} />)}
        {(q || Object.values(fv).some(Boolean)) && <Button icon={X} onClick={() => { setQ(""); setFv({}); setPage(1); }} data-testid={`${testid}-clear-btn`}>Limpar</Button>}
      </div>
      <DataTable testid={`${testid}-table-${kind}`} rows={data.rows || []} columns={columns} loading={loading} />
      <Pager total={data.total || 0} page={page} per={per} setPage={setPage} setPer={setPer} testid={testid} />
    </>
  );
}

const opts = (l) => (l || []).map((x) => ({ value: x, label: x }));
const dates = { key: "dates", type: "dates" };
const lineF = { key: "line_id", type: "lookup", label: "Qualquer linha", endpoint: "/admin/lines", labelOf: (r) => r.username };
const streamF = { key: "stream_id", type: "lookup", label: "Qualquer canal", endpoint: "/admin/streams", labelOf: (r) => r.name };
const serverF = { key: "server_id", label: "Todos os servidores", options: (l) => (l.servers || []).map((s) => ({ value: s.id, label: s.name })) };
const LEVELS = ["error", "warn", "info"].map((x) => ({ value: x, label: x }));

export default function Logs() {
  const [tab, setTab] = useUrlTab("tab", Object.keys(TABS), "activity");
  const [lk] = useLookups();
  const [meta, setMeta] = useState({});
  useEffect(() => { api("/admin/logs/meta").then(setMeta).catch(() => {}); }, []);
  const FILTERS = {
    activity: [{ key: "actor", label: "Todos os usuários", options: () => opts(meta.actors) }, { key: "action", label: "Todas as ações", options: () => opts(meta.actions) }, dates],
    streams: [streamF, serverF, { key: "level", label: "Todos os níveis", options: LEVELS }, dates],
    connections: [lineF, streamF, serverF, dates],
    credits: [{ key: "reseller_id", label: "Todos os revendedores", options: (l) => (l.resellers || []).map((r) => ({ value: r.id, label: r.name })) }, dates],
  };
  return (
    <div className="space-y-4 rise" data-testid="logs-page">
      <PageHead title="Registros" sub="Tudo o que admins e revendedores fazem, incidentes de stream e movimentações de créditos" />
      <Card>
        <div className="flex flex-wrap items-center gap-2 p-3 border-b border-white/10">
          {Object.entries(TABS).map(([k, [l]]) => (
            <button key={k} data-testid={`logs-tab-${k}`} onClick={() => setTab(k)}
              className={cx("px-3 h-8 rounded-md text-xs font-medium transition-colors", tab === k ? "bg-orange-600/20 text-orange-200" : "text-slate-400 hover:text-slate-200 hover:bg-white/5")}>{l}</button>
          ))}
        </div>
        <LogTable key={tab} base="/admin/logs" kind={tab} columns={TABS[tab][1]} filters={FILTERS[tab]} lookups={lk} testid="logs" />
      </Card>
    </div>
  );
}
