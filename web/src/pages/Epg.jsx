import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Database, Download, ListChecks, RefreshCw, Search, Tv, Wand2, Check, X } from "lucide-react";
import { api, fmt } from "../api";
import ResourcePage, { useLookups } from "../Resource";
import { Button, Card, Go, IconBtn, Input, PageHead, Select, Status, Tabs, usePoll, useToast } from "../ui";

/* one EPG source per live category; channels are linked automatically */
function AutoGuide({ onDone }) {
  const toast = useToast();
  const [lk] = useLookups(true);
  const [cats, setCats] = useState([]);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api("/admin/categories", { query: { kind: "live", per_page: 500 } }).then((d) => setCats(d.rows || [])).catch(() => {}), []);
  useEffect(() => { load(); }, [load]);
  const setSrc = async (c, v) => {
    try { await api(`/admin/categories/${c.id}`, { method: "PUT", body: { epg_source_id: v ? Number(v) : null } }); toast(v ? `Matching ${c.name}…` : `${c.name}: automatic guide off`); setTimeout(() => { load(); onDone(); }, 1500); }
    catch (e) { toast(e.message, "err"); }
  };
  const run = async () => {
    setBusy(true);
    try { const r = await api("/admin/epg/automatch", { method: "POST" }); toast(`${r.matched} linked · ${r.kept} already linked · ${r.review} to review${r.ignored?.length ? ` · ignored words: ${r.ignored.join(", ")}` : ""}`); load(); onDone(); } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  return (
    <Card className="p-4 space-y-3" data-testid="epg-auto-guide">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div><h2 className="font-mono text-sm font-semibold">Guia automático por categoria</h2>
          <p className="text-[11px] text-slate-500">Escolha um guia para uma categoria: os canais dela são vinculados pelo nome. Palavras repetidas no início ou no fim dos nomes da categoria (marcas do provedor como “Telus”, “PrimeVideo”, códigos de país) são ignoradas. Só as correspondências certas são aplicadas, as demais esperam em “Para revisar”. Roda de novo após cada importação de guia.</p></div>
        <Button icon={Wand2} loading={busy} onClick={run} data-testid="epg-automatch-btn">Relacionar todos agora</Button>
      </div>
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2">
        {cats.length === 0 && <span className="text-[11px] text-slate-500">Nenhuma categoria ao vivo ainda.</span>}
        {cats.map((c) => (
          <div key={c.id} className="flex items-center gap-2 rounded-md bg-side border border-white/5 px-2.5 py-1.5" data-testid={`epg-cat-${c.id}`}>
            <div className="min-w-0 flex-1"><div className="text-xs truncate">{c.name}</div>
              <div className="text-[10px] font-mono text-slate-500">{c.items} channels{c.epg_review > 0 && <span className="text-amber-300"> · {c.epg_review} to review</span>}</div></div>
            <div className="w-40 shrink-0"><Select value={c.epg_source_id ?? ""} onChange={(e) => setSrc(c, e.target.value)} data-testid={`epg-cat-source-${c.id}`}
              placeholder="Sem guia automático" options={(lk.epg_sources || []).map((e) => ({ value: e.id, label: e.name }))} /></div>
          </div>
        ))}
      </div>
    </Card>
  );
}

/* channels without a sure match: tap a suggestion, or search the guide and tap a result */
function Review({ onChange }) {
  const toast = useToast();
  const [rows, setRows] = useState(null);
  const load = useCallback(() => api("/admin/epg/unmatched").then(setRows).catch(() => setRows([])), []);
  useEffect(() => { load(); }, [load]);
  const assign = async (r, ch, o) => {
    try {
      await api("/admin/epg/assign", { method: "POST", body: { stream_id: r.id, channel_id: ch, source_id: o?.source_id } });
      toast(ch ? `${r.name} → ${ch}${o?.source_name && o.source_id !== r.epg_source_id ? ` (${o.source_name})` : ""}` : `${r.name}: no guide`);
      setRows((x) => x.filter((y) => y.id !== r.id)); onChange();
    }
    catch (e) { toast(e.message, "err"); }
  };
  if (!rows) return <Card className="p-4 text-[11px] text-slate-500" data-testid="epg-review-loading">Procurando os canais de guia mais próximos…</Card>;
  return (
    <Card className="p-4 space-y-3" data-testid="epg-review">
      <div>
        <h2 className="font-mono text-sm font-semibold">Para revisar <span className="text-slate-500">({rows.length})</span></h2>
        <p className="text-[11px] text-slate-500">Toque no canal do guia certo para vincular. Nada é vinculado até você tocar num. Canais próximos dos seus outros guias importados também aparecem: tocar num deles vincula o canal àquele guia.</p>
      </div>
      {rows.length === 0 && <p className="text-[11px] text-slate-500" data-testid="epg-review-empty">Nada para revisar.</p>}
      <div className="divide-y divide-white/5">
        {rows.map((r) => <ReviewRow key={r.id} r={r} assign={assign} />)}
      </div>
    </Card>
  );
}

const PICK_CLS = "flex items-center gap-2 rounded-md border border-white/10 px-2.5 py-2 text-left text-[11px] hover:border-orange-500/50 hover:bg-orange-600/10 transition-colors";

function Pick({ o, onPick, testid, guide }) {
  return (
    <button type="button" onClick={() => onPick(o)} data-testid={testid} title={o.channel_id} className={PICK_CLS}>
      {o.icon ? <img src={o.icon} alt="" className="w-5 h-5 object-contain shrink-0" /> : <Tv className="w-4 h-4 text-slate-600 shrink-0" />}
      <span className="min-w-0 flex-1"><span className="block truncate">{o.display_name}</span>{o.score == null && <span className="block text-[10px] font-mono text-slate-500 truncate">{o.channel_id}</span>}</span>
      {guide && <span className="shrink-0 rounded bg-purple-500/15 px-1.5 py-0.5 text-[9px] text-purple-200" data-testid={`${testid}-guide`}>{o.source_name}</span>}
      {o.twins > 0 && <span className="text-[9px] text-slate-500">+{o.twins}</span>}
      {o.score != null ? <span className="font-mono text-slate-500">{Math.round(o.score * 100)}%</span> : <Check className="w-3.5 h-3.5 text-slate-600 shrink-0" />}
    </button>
  );
}

function ReviewRow({ r, assign }) {
  const others = r.others || [];
  const [searching, setSearching] = useState(r.suggestions.length + others.length === 0 ? "auto" : "");
  const pick = (o) => assign(r, o.channel_id, o);
  return (
    <div className="py-3 space-y-2" data-testid={`epg-review-${r.id}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <Go to={`/streams?open=${r.id}&form_tab=epg`} testid={`epg-review-stream-${r.id}`} className="text-xs font-medium truncate block">{r.name}</Go>
          <div className="text-[10px] text-slate-500 truncate">{r.category_name} · {r.source_name}</div>
          {r.searched && <div className="text-[10px] text-slate-500 truncate" data-testid={`epg-review-searched-${r.id}`}>searched as “{r.searched}”</div>}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button icon={Search} onClick={() => setSearching((s) => (s ? "" : "user"))} data-testid={`epg-search-toggle-${r.id}`}>{searching ? "Close" : "Search"}</Button>
          <Button icon={X} onClick={() => assign(r, "")} data-testid={`epg-none-${r.id}`}>Sem guia</Button>
        </div>
      </div>
      {r.suggestions.length > 0 ? (
        <div className="grid grid-cols-1 sm:flex sm:flex-wrap gap-1.5" data-testid={`epg-suggestions-${r.id}`}>
          {r.suggestions.map((sg) => <Pick key={sg.channel_id} o={{ ...sg, source_id: r.epg_source_id }} onPick={pick} testid={`epg-suggest-${r.id}-${sg.channel_id}`} />)}
        </div>
      ) : <p className="text-[11px] text-slate-500" data-testid={`epg-suggest-none-${r.id}`}>No close channel in {r.source_name}.</p>}
      {others.length > 0 && (
        <div className="space-y-1" data-testid={`epg-others-${r.id}`}>
          <div className="text-[10px] uppercase tracking-wider text-slate-500">Em outros guias</div>
          <div className="grid grid-cols-1 sm:flex sm:flex-wrap gap-1.5">
            {others.map((sg) => <Pick key={`${sg.source_id}-${sg.channel_id}`} o={sg} guide onPick={pick} testid={`epg-other-${r.id}-${sg.source_id}-${sg.channel_id}`} />)}
          </div>
        </div>
      )}
      {searching && <GuideSearch r={r} focus={searching === "user"} onPick={pick} />}
    </div>
  );
}

/* search the category's guide or every guide (accents / punctuation ignored); Enter only searches, a result must be tapped to link it */
function GuideSearch({ r, focus, onPick }) {
  const [q, setQ] = useState("");
  const [all, setAll] = useState(false);
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const run = useCallback(async (text) => {
    const n = ++seq.current;
    if (!text.trim()) { setRes(null); return; }
    setBusy(true);
    const d = await api("/admin/epg/channels", { query: { q: text.trim(), source: all ? 0 : r.epg_source_id } }).catch(() => []);
    if (n === seq.current) { setRes(d); setBusy(false); }
  }, [r.epg_source_id, all]);
  useEffect(() => { const t = setTimeout(() => run(q), 350); return () => clearTimeout(t); }, [q, run]);
  const submit = (e) => { e.preventDefault(); document.activeElement?.blur(); run(q); };
  return (
    <div className="space-y-2" data-testid={`epg-search-panel-${r.id}`}>
      <form onSubmit={submit} className="flex flex-wrap items-center gap-1.5">
        <Input autoFocus={focus} enterKeyHint="search" className="flex-1 min-w-0 sm:flex-none sm:w-72" placeholder="Buscar no guia…" value={q} onChange={(e) => setQ(e.target.value)} data-testid={`epg-search-${r.id}`} />
        <Button type="submit" icon={Search} loading={busy} data-testid={`epg-search-btn-${r.id}`}>Buscar</Button>
        <div className="w-full sm:w-48">
          <Select value={all ? "all" : "cat"} onChange={(e) => setAll(e.target.value === "all")} data-testid={`epg-search-scope-${r.id}`}
            options={[{ value: "cat", label: `In ${r.source_name}` }, { value: "all", label: "Em todos os guias" }]} />
        </div>
      </form>
      {res && res.length === 0 && <p className="text-[11px] text-slate-500" data-testid={`epg-search-empty-${r.id}`}>No guide channel found for “{q.trim()}”{all ? "" : ` in ${r.source_name}`}.</p>}
      {res && res.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 max-h-80 overflow-y-auto" data-testid={`epg-search-results-${r.id}`}>
          {res.map((o) => <Pick key={`${o.source_id}-${o.channel_id}`} o={o} guide={all} onPick={onPick} testid={`epg-search-pick-${r.id}-${o.source_id}-${o.channel_id}`} />)}
        </div>
      )}
    </div>
  );
}

function ChannelBrowser() {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState([]);
  useEffect(() => {
    const t = setTimeout(() => api("/admin/epg/channels", { query: { q } }).then(setRows).catch(() => {}), 250);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <Card className="p-4 space-y-3" data-testid="epg-channel-browser">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <h2 className="font-mono text-sm font-semibold">Canais do guia</h2>
        <div className="relative w-full sm:w-72">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-500" />
          <Input data-testid="epg-channel-search" placeholder="Buscar canais do guia…" value={q} onChange={(e) => setQ(e.target.value)} className="pl-8" />
        </div>
      </div>
      <p className="text-[11px] text-slate-500">Copie um id de canal para o campo “Canal do guia de TV” de um stream ao vivo para vincular a programação.</p>
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2 max-h-80 overflow-y-auto">
        {rows.length === 0 && <span className="text-[11px] text-slate-500">Nenhum canal de guia ainda — adicione uma fonte e importe.</span>}
        {rows.map((c) => (
          <div key={`${c.source_id}-${c.channel_id}`} className="flex items-center gap-2 rounded-md bg-side border border-white/5 px-2.5 py-1.5" data-testid={`epg-channel-${c.source_id}-${c.channel_id}`}>
            {c.icon ? <img src={c.icon} alt="" className="w-6 h-6 object-contain" /> : <div className="w-6 h-6 rounded bg-slate-800" />}
            <div className="min-w-0"><div className="font-mono text-[11px] text-orange-300 truncate">{c.channel_id}</div><div className="text-[11px] text-slate-400 truncate">{c.display_name} <span className="text-slate-600">· {c.source_name}</span></div></div>
          </div>
        ))}
      </div>
    </Card>
  );
}

const TABS = [["sources", "Fontes", Database], ["auto", "Automatic guide", Wand2], ["review", "Para revisar", ListChecks], ["channels", "Canais do guia", Tv]];

export default function Epg() {
  const [sp, setSp] = useSearchParams();
  const tab = TABS.some(([k]) => k === sp.get("tab")) ? sp.get("tab") : "sources";
  const [rk, setRk] = useState(0);
  const [todo, setTodo] = useState(null);
  useEffect(() => {
    api("/admin/categories", { query: { kind: "live", per_page: 500 } }).then((d) => setTodo((d.rows || []).reduce((n, c) => n + (c.epg_source_id ? c.epg_review || 0 : 0), 0))).catch(() => {});
  }, [rk]);
  const bump = () => setRk((k) => k + 1);
  const tabs = TABS.map(([k, l, I]) => [k, k === "review" && todo ? `${l} (${todo})` : l, I]);
  return (
    <div className="space-y-4 rise" data-testid="epg-page">
      <PageHead title="Guia de TV (EPG)" sub="As fontes XMLTV são reimportadas automaticamente todos os dias" />
      <Card className="p-2"><Tabs testid="epg-tab" value={tab} onChange={(k) => setSp({ tab: k })} tabs={tabs} /></Card>
      {tab === "sources" && <Sources />}
      {tab === "auto" && <AutoGuide onDone={bump} />}
      {tab === "review" && <Review onChange={bump} />}
      {tab === "channels" && <ChannelBrowser />}
    </div>
  );
}

const host = (u) => { try { return new URL(u).host; } catch { return u; } };
const busyRow = (r) => r.last_status === "queued" || r.last_status === "importing";

function GuideState({ r }) {
  if (r.last_status === "queued") return <Status value="pending" label="waiting" testid={`epg-src-state-${r.id}`} />;
  if (r.last_status === "importing") return <Status value="connecting" label="loading" testid={`epg-src-state-${r.id}`} />;
  if (!r.last_status) return <Status value="idle" label="nunca carregado" testid={`epg-src-state-${r.id}`} />;
  const bad = r.last_status.startsWith("Failed");
  return <span className={bad ? "text-[11px] text-rose-300" : "text-[11px] text-slate-400"} title={r.last_status} data-testid={`epg-src-state-${r.id}`}>{r.last_status}</span>;
}

/* every guide, loaded one after another (XC_VM "Force reload"); polls while guides wait or load */
function UpdateAll({ onTick }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [q, setQ] = useState(null);
  const poll = useCallback(() => api("/admin/epg_sources", { query: { per_page: 500 } }).then((d) => {
    const rows = d.rows || [];
    setQ({ waiting: rows.filter((r) => r.last_status === "queued").length, loading: rows.find((r) => r.last_status === "importing")?.name, total: rows.length });
  }).catch(() => {}), []);
  useEffect(() => { poll(); }, [poll]);
  const active = q && (q.waiting > 0 || q.loading);
  usePoll(() => { if (active) { poll(); onTick(); } }, 5000, [active]);
  const run = async () => {
    setBusy(true);
    try { const r = await api("/admin/epg_sources/import_all", { method: "POST" }); toast(`${r.queued} guide(s) queued, loaded one after another`); poll(); onTick(); } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      {active && <span className="text-[11px] font-mono text-orange-300" data-testid="epg-update-progress">{q.loading ? `loading ${q.loading} · ` : ""}{q.waiting} waiting</span>}
      <Button variant="primary" icon={RefreshCw} loading={busy} onClick={run} data-testid="epg-update-all-btn">Atualizar todos os guias</Button>
    </div>
  );
}

function Sources() {
  const toast = useToast();
  const [rk, setRk] = useState(0);
  const tick = useCallback(() => setRk((k) => k + 1), []);
  const imp = async (r) => {
    try { await api(`/admin/epg_sources/${r.id}/import`, { method: "POST" }); toast(`${r.name}: reload queued first`); tick(); } catch (e) { toast(e.message, "err"); }
  };
  return (
      <ResourcePage testid="epg-sources" compact title="Fontes XMLTV" endpoint="/admin/epg_sources" reloadKey={rk} onSaved={() => setTimeout(tick, 1500)}
        sub="Um guia novo é carregado na hora; cada guia com atualização diária ligada é recarregado uma vez por dia (Configurações › hora de atualização do guia)"
        createLabel="Add XMLTV source" defaults={{ enabled: true, days_keep: 7, offset_min: 0 }}
        header={() => <UpdateAll onTick={tick} />}
        fields={[
          { key: "name", label: "Nome", required: true },
          { key: "url", label: "XMLTV URL (.xml or .xml.gz)", required: true, full: true },
          { key: "days_keep", label: "Dias a manter", type: "number", hint: "Past programmes kept for catch-up (0 = forever)" },
          { key: "offset_min", label: "Deslocamento em minutos", type: "number", hint: "Desloca toda a programação, ex.: -60 quando o guia está uma hora atrasado" },
          { key: "enabled", label: "Atualização diária", type: "toggle", toggleLabel: "Reload this guide every day" },
        ]}
        columns={[
          { key: "name", label: "Nome", render: (r) => <span className="font-medium">{r.name}</span> },
          { key: "url", label: "Fonte", className: "max-w-[220px] truncate", render: (r) => <span className="font-mono text-[11px] text-slate-400" title={r.url}>{host(r.url)}</span> },
          { key: "channel_count", label: "Canais", render: (r) => <span className="font-mono text-orange-300" data-testid={`epg-src-channels-${r.id}`}>{r.channel_count}</span> },
          { key: "programme_count", label: "Programmes", render: (r) => <span className="font-mono text-orange-300">{r.programme_count}</span> },
          { key: "days_keep", label: "Dias mantidos", render: (r) => <span className="font-mono text-slate-400">{r.days_keep || "∞"}</span> },
          { key: "enabled", label: "Daily", render: (r) => <Status value={r.enabled ? "active" : "disabled"} label={r.enabled ? "on" : "off"} testid={`epg-src-daily-${r.id}`} /> },
          { key: "last_import", label: "Last updated", render: (r) => <span className="font-mono text-slate-400">{fmt.dateTime(r.last_import)}</span> },
          { key: "last_status", label: "Situação", className: "max-w-[260px] truncate", render: (r) => <GuideState r={r} /> },
        ]}
        rowActions={(r) => <IconBtn icon={Download} title="Recarregar agora" disabled={busyRow(r)} data-testid={`epg-import-${r.id}`} onClick={() => imp(r)} />}
      />
  );
}
