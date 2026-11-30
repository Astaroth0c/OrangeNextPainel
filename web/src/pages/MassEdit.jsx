import { useCallback, useEffect, useMemo, useState } from "react";
import { Radio, Film, Clapperboard, ListVideo, Users, Search, Check, X } from "lucide-react";
import { api, fmt } from "../api";
import { useAuth } from "../App";
import { can } from "../perms";
import { DataTable, useLookups } from "../Resource";
import { LookupSelect, Pager } from "../Filters";
import { Button, Card, Confirm, Input, PageHead, Select, Tabs, Textarea, Toggle, cx, useToast } from "../ui";
import { FORMATS, LINE_STATUS } from "./Business";

const CONTAINERS = ["mp4", "mkv", "avi", "ts", "m4v", "mov", "webm"].map((v) => ({ value: v, label: v }));
const STATES = [["online", "Online"], ["down", "Down"], ["stopped", "Stopped"], ["starting", "Starting"], ["on_demand", "On demand"], ["timeshift", "Timeshift"]]
  .map(([value, label]) => ({ value, label }));
const ENABLED = [{ value: "true", label: "Enabled" }, { value: "false", label: "Disabled" }];
const opts = (list) => (list || []).map((x) => ({ value: x.id, label: x.name }));
const cats = (kind) => (l) => opts((l.categories || []).filter((c) => c.kind === kind));

// [field, label, editor, options(lookups)] — only ticked fields are sent
const F = {
  cat: (kind) => ["category_id", "Category", "select", cats(kind)],
  enabled: ["enabled", "Enabled", "bool"],
  proxy: ["proxy_id", "Source proxy", "select", (l) => opts(l.proxies)],
  ua: ["user_agent", "Source user agent", "text"],
  headers: ["headers", "Source HTTP headers", "textarea"],
  server: ["server_id", "Server", "select", (l) => opts(l.servers)],
  container: ["container", "Container", "select", () => CONTAINERS],
  year: ["year", "Year", "int"],
  genre: ["genre", "Genre", "text"],
};

const KINDS = {
  streams: {
    label: "Live channels", icon: Radio, page: "streams", bouquets: true, servers: true,
    cols: [{ key: "name", label: "Channel" }, { key: "category_name", label: "Category" },
      { key: "server_ids", label: "Servers", render: (r, l) => (r.server_ids || []).map((i) => (l.servers || []).find((s) => s.id === i)?.name || `#${i}`).join(", ") },
      { key: "always_on", label: "Mode", render: (r) => (r.always_on ? "24/7" : "On demand") }, { key: "enabled", label: "Enabled", render: (r) => (r.enabled ? "yes" : "no") }],
    filters: (l) => [["category_id", "All categories", [{ value: "none", label: "No category" }, ...cats("live")(l)]],
      ["server_id", "All servers", [{ value: "none", label: "No server" }, ...opts(l.servers)]], ["state", "Any status", STATES], ["enabled", "Enabled or not", ENABLED]],
    fields: [F.cat("live"), F.enabled, ["always_on", "Always on (24/7)", "bool", null, "Off = on demand: starts with the first viewer"], F.proxy, F.ua, F.headers,
      ["tv_archive", "Timeshift (catch-up)", "bool"], ["tv_archive_days", "Timeshift days", "int"], ["archive_server_id", "Timeshift server", "select", (l) => opts(l.servers)],
      ["tree_fallback", "Fallback to the source when the parent server is down", "bool"], ["epg_source_id", "Guide source", "select", (l) => opts(l.epg_sources)],
      ["epg_lang", "Guide language", "text"], ["notes", "Notes", "textarea"]],
  },
  movies: {
    label: "Movies", icon: Film, page: "movies", bouquets: true,
    cols: [{ key: "name", label: "Movie" }, { key: "year", label: "Year" }, { key: "category_name", label: "Category" }, { key: "container", label: "Container" },
      { key: "enabled", label: "Enabled", render: (r) => (r.enabled ? "yes" : "no") }],
    filters: (l) => [["category_id", "All categories", [{ value: "none", label: "No category" }, ...cats("movie")(l)]], ["server_id", "All servers", opts(l.servers)], ["enabled", "Enabled or not", ENABLED]],
    fields: [F.cat("movie"), F.enabled, F.proxy, F.ua, F.headers, F.container, F.server, F.year, F.genre],
  },
  series: {
    label: "Series", icon: Clapperboard, page: "series", bouquets: true,
    cols: [{ key: "name", label: "Series" }, { key: "year", label: "Year" }, { key: "category_name", label: "Category" }, { key: "episode_count", label: "Episodes" },
      { key: "enabled", label: "Enabled", render: (r) => (r.enabled ? "yes" : "no") }],
    filters: (l) => [["category_id", "All categories", [{ value: "none", label: "No category" }, ...cats("series")(l)]], ["enabled", "Enabled or not", ENABLED]],
    fields: [F.cat("series"), F.enabled, F.year, F.genre],
  },
  episodes: {
    label: "Episodes", icon: ListVideo, page: "series", series: true,
    cols: [{ key: "title", label: "Episode" }, { key: "season", label: "Season" }, { key: "episode", label: "Ep." }, { key: "container", label: "Container" },
      { key: "enabled", label: "Enabled", render: (r) => (r.enabled ? "yes" : "no") }],
    filters: () => [],
    fields: [F.enabled, F.container, F.proxy, F.server],
  },
  lines: {
    label: "Lines", icon: Users, page: "lines", bouquets: true, extend: true,
    cols: [{ key: "username", label: "Username" }, { key: "owner_name", label: "Owner", render: (r) => r.owner_name || "Admin" }, { key: "package_name", label: "Package" },
      { key: "max_connections", label: "Conn." }, { key: "expires_at", label: "Expires", render: (r) => (r.expires_at ? fmt.dateTime(r.expires_at) : "never") }],
    filters: (l) => [["status", "Any status", LINE_STATUS], ["owner_id", "All owners", [{ value: "none", label: "Admin" }, ...opts(l.resellers)]], ["package_id", "All packages", opts(l.packages)]],
    fields: [F.enabled, ["is_trial", "Trial", "bool"], ["max_connections", "Max connections", "int"], ["owner_id", "Owner (reseller)", "select", (l) => opts(l.resellers), "Empty = admin"],
      ["package_id", "Package", "select", (l) => opts(l.packages)], ["expires_at", "Expiry date", "datetime", null, "Empty = never expires"],
      ["allowed_formats", "Allowed formats", "formats"], ["lock_ip", "Locked IP", "text", null, "Empty = no IP lock"], ["lock_ua", "Locked app (user agent)", "text", null, "Empty = no app lock"],
      ["notes", "Notes", "textarea"]],
  },
};

function Editor({ f, value, set, lookups }) {
  const [key, , type, options] = f;
  const tid = `mass-value-${key}`;
  switch (type) {
    case "bool": return <Toggle testid={tid} checked={!!value} onChange={set} label={value ? "Yes" : "No"} />;
    case "int": return <Input data-testid={tid} type="number" value={value ?? ""} onChange={(e) => set(e.target.value === "" ? null : Number(e.target.value))} />;
    case "textarea": return <Textarea data-testid={tid} rows={2} value={value ?? ""} onChange={(e) => set(e.target.value)} />;
    case "select": return <Select data-testid={tid} value={value ?? ""} placeholder="— None —" options={options(lookups)} onChange={(e) => set(e.target.value === "" ? null : isNaN(e.target.value) ? e.target.value : Number(e.target.value))} />;
    case "datetime": return <Input data-testid={tid} type="datetime-local" value={value ? new Date(new Date(value).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : ""} onChange={(e) => set(e.target.value ? new Date(e.target.value).toISOString() : null)} />;
    case "formats": return (
      <div className="flex gap-1.5" data-testid={tid}>
        {FORMATS.map((o) => { const on = (value || []).includes(o.value); return (
          <button type="button" key={o.value} data-testid={`${tid}-${o.value}`} onClick={() => set(on ? (value || []).filter((x) => x !== o.value) : [...(value || []), o.value])}
            className={cx("px-2 py-0.5 rounded text-[11px] border", on ? "bg-blue-600/25 border-blue-500/50 text-blue-200" : "border-white/10 text-slate-400")}>{o.label}</button>); })}
      </div>);
    default: return <Input data-testid={tid} value={value ?? ""} onChange={(e) => set(e.target.value)} />;
  }
}

const DEFAULTS = { bool: false, formats: ["ts", "m3u8"] };

function FieldRow({ f, on, toggle, value, set, lookups }) {
  return (
    <div className={cx("grid grid-cols-[auto_minmax(140px,220px)_1fr] items-center gap-3 px-3 py-2 rounded-md transition-colors", on ? "bg-blue-500/5" : "opacity-70 hover:opacity-100")} data-testid={`mass-field-${f[0]}`}>
      <input type="checkbox" className="accent-blue-500" checked={on} onChange={toggle} data-testid={`mass-tick-${f[0]}`} />
      <div className="text-xs"><div className="text-slate-200">{f[1]}</div>{f[4] && <div className="text-[10px] text-slate-500">{f[4]}</div>}</div>
      <div className={cx(!on && "pointer-events-none")} onClick={() => !on && toggle()}><Editor f={f} value={value} set={set} lookups={lookups} /></div>
    </div>
  );
}

function ListOp({ title, testid, op, setOp, options }) {
  return (
    <div className={cx("grid grid-cols-[auto_minmax(140px,220px)_1fr] items-start gap-3 px-3 py-2 rounded-md", op.on ? "bg-blue-500/5" : "opacity-70 hover:opacity-100")} data-testid={testid}>
      <input type="checkbox" className="accent-blue-500 mt-2" checked={op.on} onChange={() => setOp({ ...op, on: !op.on })} data-testid={`${testid}-tick`} />
      <div className="text-xs pt-1.5 text-slate-200">{title}</div>
      <div className="space-y-2">
        <Select value={op.mode} onChange={(e) => setOp({ ...op, mode: e.target.value, on: true })} data-testid={`${testid}-mode`}
          options={[{ value: "add", label: "Add to" }, { value: "remove", label: "Remove from" }, { value: "replace", label: "Replace with (only these)" }]} />
        <div className="flex flex-wrap gap-1.5 p-2 rounded-md bg-side border border-white/15 min-h-9">
          {options.length === 0 && <span className="text-[11px] text-slate-500">Nothing to choose yet</span>}
          {options.map((o) => { const on = op.ids.includes(o.value); return (
            <button type="button" key={o.value} data-testid={`${testid}-opt-${o.value}`} onClick={() => setOp({ ...op, on: true, ids: on ? op.ids.filter((x) => x !== o.value) : [...op.ids, o.value] })}
              className={cx("px-2 py-0.5 rounded text-[11px] border transition-colors", on ? "bg-blue-600/25 border-blue-500/50 text-blue-200" : "border-white/10 text-slate-400 hover:text-slate-200")}>{o.label}</button>); })}
        </div>
      </div>
    </div>
  );
}

function useList(kind, filter, page, per) {
  const [data, setData] = useState({ total: 0, rows: [] });
  const [loading, setLoading] = useState(false);
  const load = useCallback(() => {
    if (kind === "episodes" && !filter.series_id) { setData({ total: 0, rows: [] }); return; }
    setLoading(true);
    api(`/admin/${kind}`, { query: { ...filter, page, per_page: per, ...(kind === "streams" && !filter.stream_type ? { stream_type: "live" } : {}) } })
      .then(setData).catch(() => setData({ total: 0, rows: [] })).finally(() => setLoading(false));
  }, [kind, filter, page, per]);
  useEffect(load, [load]);
  return [data, loading, load];
}

const EMPTY_OP = { on: false, mode: "add", ids: [] };

function KindEditor({ kind, lookups }) {
  const toast = useToast();
  const K = KINDS[kind];
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState({});
  const [page, setPage] = useState(1);
  const [per, setPer] = useState(50);
  const [sel, setSel] = useState([]);
  const [all, setAll] = useState(false);
  const [on, setOn] = useState([]);
  const [vals, setVals] = useState({});
  const [bq, setBq] = useState(EMPTY_OP);
  const [srv, setSrv] = useState(EMPTY_OP);
  const [ext, setExt] = useState({ on: false, days: 30 });
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [data, loading, reload] = useList(kind, filter, page, per);
  useEffect(() => {
    if ((filter.q || "") === q) return undefined;
    const t = setTimeout(() => { setFilter((f) => ({ ...f, q })); setPage(1); }, 350);
    return () => clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setSel([]); setAll(false); }, [filter]);
  const setF = (k, v) => { setFilter((f) => ({ ...f, [k]: v })); setPage(1); };
  const count = all ? data.total : sel.length;
  const changes = on.length + (bq.on ? 1 : 0) + (srv.on ? 1 : 0) + (ext.on ? 1 : 0);
  const tick = (f) => {
    if (on.includes(f[0])) return setOn(on.filter((x) => x !== f[0]));
    setOn([...on, f[0]]);
    if (vals[f[0]] === undefined && DEFAULTS[f[2]] !== undefined) setVals({ ...vals, [f[0]]: DEFAULTS[f[2]] });
  };
  const apply = async () => {
    setBusy(true);
    const set = Object.fromEntries(on.map((k) => [k, vals[k] ?? (K.fields.find((f) => f[0] === k)[2] === "text" || K.fields.find((f) => f[0] === k)[2] === "textarea" ? "" : null)]));
    const body = { set, ...(all ? { all: true, filter: { ...filter, ...(kind === "streams" && !filter.stream_type ? { stream_type: "live" } : {}) } } : { ids: sel }) };
    if (bq.on) body.bouquets = { mode: bq.mode, ids: bq.ids };
    if (srv.on) body.servers = { mode: srv.mode, ids: srv.ids };
    if (ext.on) body.extend_days = Number(ext.days) || 0;
    try {
      const r = await api(`/admin/mass/${kind}`, { method: "POST", body });
      toast(`${r.updated} item(s) updated${r.bouquets_changed ? `, ${r.bouquets_changed} bouquet(s) changed` : ""}`);
      setConfirm(false); setSel([]); setAll(false); reload();
    } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  const cols = K.cols.map((c) => (c.render ? { ...c, render: (r) => c.render(r, lookups) } : c));
  return (
    <div className="grid xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] gap-4 items-start">
      <Card className="overflow-hidden" data-testid={`mass-list-${kind}`}>
        <div className="p-3 flex flex-wrap gap-2 border-b border-white/10">
          <div className="relative w-56"><Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-500" />
            <Input className="pl-8" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} data-testid="mass-search" /></div>
          {K.series && <LookupSelect className="w-64" endpoint="/admin/series" placeholder="Pick a series" value={filter.series_id || ""} onChange={(x) => setF("series_id", x)} testid="mass-filter-series" />}
          {K.filters(lookups).map(([k, label, options]) => (
            <div key={k} className="w-44"><Select value={filter[k] || ""} placeholder={label} options={options} onChange={(e) => setF(k, e.target.value)} data-testid={`mass-filter-${k}`} /></div>
          ))}
        </div>
        <div className="px-3 py-2 flex flex-wrap items-center gap-3 text-[11px] font-mono border-b border-white/5 bg-blue-500/[0.03]" data-testid="mass-selection-bar">
          <span className="text-slate-300" data-testid="mass-selected-count">{all ? `All ${data.total} matching` : `${sel.length} selected`}</span>
          {data.total > 0 && !all && <button className="text-blue-300 hover:text-blue-200" onClick={() => { setAll(true); setSel([]); }} data-testid="mass-select-all-matching">Select all {data.total} matching</button>}
          {(all || sel.length > 0) && <button className="text-slate-400 hover:text-slate-200 inline-flex items-center gap-1" onClick={() => { setAll(false); setSel([]); }} data-testid="mass-clear-selection"><X className="w-3 h-3" />Clear</button>}
          {kind === "episodes" && !filter.series_id && <span className="text-amber-300">Pick a series to list its episodes</span>}
        </div>
        <div className={cx(all && "opacity-60 pointer-events-none")}>
          <DataTable rows={data.rows} columns={cols} sel={sel} setSel={setSel} loading={loading} testid="mass-table" />
        </div>
        <Pager total={data.total} page={page} per={per} setPage={setPage} setPer={setPer} testid="mass-table" />
      </Card>
      <Card className="p-4 space-y-3 xl:sticky xl:top-20" data-testid={`mass-changes-${kind}`}>
        <div className="flex items-center justify-between">
          <h2 className="font-mono text-sm font-semibold">Changes</h2>
          <span className="text-[11px] text-slate-500">Only the ticked fields change</span>
        </div>
        <div className="space-y-1 max-h-[60vh] overflow-y-auto pr-1">
          {K.fields.map((f) => <FieldRow key={f[0]} f={f} on={on.includes(f[0])} toggle={() => tick(f)} value={vals[f[0]]} set={(x) => setVals({ ...vals, [f[0]]: x })} lookups={lookups} />)}
          {K.bouquets && <ListOp title="Bouquets" testid="mass-bouquets" op={bq} setOp={setBq} options={opts(lookups.bouquets)} />}
          {K.servers && <ListOp title="Servers" testid="mass-servers" op={srv} setOp={setSrv} options={opts(lookups.servers)} />}
          {K.extend && (
            <div className={cx("grid grid-cols-[auto_minmax(140px,220px)_1fr] items-center gap-3 px-3 py-2 rounded-md", ext.on ? "bg-blue-500/5" : "opacity-70")} data-testid="mass-extend">
              <input type="checkbox" className="accent-blue-500" checked={ext.on} onChange={() => setExt({ ...ext, on: !ext.on })} data-testid="mass-extend-tick" />
              <div className="text-xs text-slate-200">Extend by (days)<div className="text-[10px] text-slate-500">From today for expired lines</div></div>
              <Input type="number" value={ext.days} onChange={(e) => setExt({ on: true, days: e.target.value })} data-testid="mass-extend-days" />
            </div>
          )}
        </div>
        <div className="flex items-center justify-between border-t border-white/10 pt-3">
          <span className="text-[11px] font-mono text-slate-400" data-testid="mass-summary">{changes} change(s) · {count} item(s)</span>
          <Button variant="primary" icon={Check} disabled={!count || !changes} onClick={() => setConfirm(true)} data-testid="mass-apply-btn">Apply to {count}</Button>
        </div>
      </Card>
      <Confirm open={confirm} danger={false} busy={busy} title="Apply the changes" onCancel={() => setConfirm(false)} onConfirm={apply}
        message={`${changes} change(s) will be applied to ${count} ${K.label.toLowerCase()}. Channels that change restart on their servers.`} />
    </div>
  );
}

export default function MassEdit() {
  const { user } = useAuth();
  const [lookups] = useLookups();
  const kinds = useMemo(() => Object.keys(KINDS).filter((k) => can(user, KINDS[k].page)), [user]);
  const [kind, setKind] = useState(kinds[0]);
  return (
    <div className="space-y-4 rise" data-testid="mass-edit-page">
      <PageHead title="Mass Edit" sub="Pick items (or every item of a filter), tick what to change, apply: one save for all of them." />
      {kinds.length === 0 ? <Card className="p-6 text-xs text-slate-400" data-testid="mass-no-access">Your group cannot edit content or lines.</Card> : <>
        <Card className="p-2"><Tabs testid="mass-tab" value={kind} onChange={setKind} tabs={kinds.map((k) => [k, KINDS[k].label, KINDS[k].icon])} /></Card>
        <KindEditor key={kind} kind={kind} lookups={lookups} />
      </>}
    </div>
  );
}
