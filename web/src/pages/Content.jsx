import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Clapperboard, Film, Radio, ArrowUpDown, FileText, Layers, RotateCw, Play, Plus, Server, SlidersHorizontal, Square, ListVideo, Search, Gauge, Tv } from "lucide-react";
import { api, fmt } from "../api";
import ResourcePage, { useLookups } from "../Resource";
import { LookupSelect } from "../Filters";
import { useUrlAction } from "../urlAction";
import { ServerTree, TimeshiftField } from "./StreamServers";
import { Button, Card, Go, IconBtn, Input, Modal, PageHead, Status, Tabs, Textarea, Toggle, imgSrc, usePoll, useToast } from "../ui";
import { BackupBadge, DrmKids, DrmWarning, PlaylistField, ProbeModal, SourceList, StreamDetails, SubtitlesField, cleanSubs, infoLine } from "./Media";
import { BulkMap, TracksField } from "./Tracks";
import { TranscodeField } from "./Overlay";
import { AddToBouquet } from "./BouquetEditor";
import { PreviewBtn } from "./Preview";
import { CategoryOrder } from "./CategoryOrder";
import { CategoryChannels } from "./CategoryChannels";
import { RestartCount, RestartDetails, RestartWindow, StreamStatus } from "./StreamRestarts";
import { AutoRestartField, restartOn, restartText } from "./AutoRestart";
import { BouquetsPick, ContainerPick, M3uImport, SeasonAdd, saveBouquets } from "./VodAdd";
import { CategoriesPick, EpisodeTmdb, FolderImport, ProviderPick, SeriesFolder, SourceField, SubBrowse, VodServers } from "./VodPickers";

// registered provider of the source playing now (source 1 when the channel is off)
const srcProvider = (r) => (r.source_providers || [])[Math.max(0, (r._st?.source || 1) - 1)] || ((r._st?.source || 1) === 1 ? r.provider_name : "") || "";

const serverOpts = (l) => (l.servers || []).map((s) => ({ value: s.id, label: s.role === "main" ? `${s.name} (main)` : s.name }));
const catLink = (r) => (r.category_id ? <span className="whitespace-nowrap"><Go to={`/categories?q=${encodeURIComponent(r.category_name || "")}`} testid={`cat-link-${r.id}`} className="text-slate-400">{r.category_name}</Go>
  {(r.category_ids || []).length > 0 && <span className="ml-1 text-[10px] font-mono text-orange-300" title={`Also listed in ${r.category_ids.length} more categor${r.category_ids.length > 1 ? "ies" : "y"}`} data-testid={`cat-more-${r.id}`}>+{r.category_ids.length}</span>}</span> : <span className="text-slate-500">—</span>);

// every TMDB field of a movie / series (XC VM / XUI movie_properties)
const TMDB_KEYS = ["name", "plot", "poster", "year", "rating", "genre", "duration_min", "episode_run_time", "tmdb_id", "original_name", "backdrop", "trailer",
  "cast_names", "director", "release_date", "country", "age_rating"];
export const TMDB_LANGS = [["en-US", "English (US)"], ["en-GB", "English (UK)"], ["fr-FR", "Français (France)"], ["fr-CA", "Français (Canada)"], ["es-ES", "Español"],
  ["es-MX", "Español (México)"], ["pt-BR", "Português (Brasil)"], ["pt-PT", "Português"], ["de-DE", "Deutsch"], ["it-IT", "Italiano"], ["nl-NL", "Nederlands"],
  ["pl-PL", "Polski"], ["ru-RU", "Русский"], ["uk-UA", "Українська"], ["tr-TR", "Türkçe"], ["ar-SA", "العربية"]].map(([value, label]) => ({ value, label }));
// a full YouTube link pasted as trailer keeps only its video key
const ytKey = (t) => (t || "").trim().match(/(?:v=|youtu\.be\/|embed\/|shorts\/)([\w-]{6,})/)?.[1] || (t || "").trim();

/* TMDB lookup that fills the form: title, plot, poster, backdrop, trailer, cast, director, dates, country, age rating... */
export function TmdbSearch({ type, value, set }) {
  const toast = useToast();
  const [q, setQ] = useState("");
  const [res, setRes] = useState([]);
  const [busy, setBusy] = useState(false);
  const search = async () => {
    setBusy(true);
    try { setRes(await api("/admin/tmdb/search", { query: { type, q: q || value.name || "", year: q ? "" : value.year || "", lang: value.tmdb_language || "" } })); } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  const pick = async (r) => {
    try {
      const d = await api("/admin/tmdb/details", { query: { type, id: r.id, lang: value.tmdb_language || "" } });
      TMDB_KEYS.forEach((k) => d[k] != null && d[k] !== "" && set(k, d[k]));
      setRes([]);
      toast(`Filled from TMDB: ${d.name}`);
    } catch (e) { toast(e.message, "err"); }
  };
  return (
    <div className="space-y-2" data-testid="tmdb-search">
      <div className="flex gap-2">
        <Input data-testid="tmdb-search-input" placeholder={`Search TMDB (default: "${value.name || "title"}")`} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), search())} />
        <Button icon={Search} loading={busy} onClick={search} data-testid="tmdb-search-btn">TMDB</Button>
      </div>
      {res.length > 0 && (
        <div className="max-h-64 overflow-y-auto rounded-md border border-white/10 divide-y divide-white/5" data-testid="tmdb-results">
          {res.map((r) => (
            <button type="button" key={r.id} onClick={() => pick(r)} data-testid={`tmdb-result-${r.id}`} className="w-full flex items-center gap-3 p-2 text-left hover:bg-white/5 transition-colors">
              {r.poster ? <img src={r.poster} alt="" className="w-8 h-12 object-cover rounded" /> : <div className="w-8 h-12 rounded bg-slate-800" />}
              <div className="min-w-0"><div className="text-xs font-medium truncate">{r.title} {r.year && <span className="text-slate-500">({r.year})</span>}</div>
                <div className="text-[10px] text-slate-500 line-clamp-2">{r.overview}</div></div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const catOpts = (kind) => (l) => (l.categories || []).filter((c) => c.kind === kind).map((c) => ({ value: c.id, label: c.name }));
// Live Streams: channels with Adaptive quality (beta) on, with the quality playing now when the channel runs
function AdaptiveBadge({ r }) {
  if (!r.tracks?.adaptive) return null;
  const a = r._st?.adaptive;
  const tip = ["Adaptive quality (beta) is on: when this server is slow to get the source, a lower quality of the same channel is used so it does not cut",
    a?.playing && `Playing now: ${a.playing}`, a && `Quality changes: ${a.switches || 0}`].filter(Boolean).join("\n");
  return (
    <span data-testid={`stream-adaptive-${r.id}`} title={tip} className="ml-1.5 inline-flex items-center gap-1 text-[9px] uppercase tracking-wider px-1 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-400/25">
      Adaptive{a?.playing ? <span className="normal-case font-mono text-emerald-200/80" data-testid={`stream-adaptive-playing-${r.id}`}>{a.playing}</span> : null}
    </span>
  );
}

const proxyOpts = (l) => (l.proxies || []).map((p) => ({ value: p.id, label: p.name }));
// XUI list filters: "No category" / "No servers" read as not set
const catFilter = (kind) => ({ key: "category_id", label: "Todas as categorias", options: (l) => [{ value: "none", label: "Sem categoria" }, ...catOpts(kind)(l)] });
const serverFilter = (none) => ({ key: "server_id", label: "Todos os servidores", options: (l) => [{ value: "none", label: none }, ...(l.servers || []).map((s) => ({ value: s.id, label: s.name }))] });
const STREAM_STATES = [["online", "Online"], ["down", "Para baixo"], ["stopped", "Stopped"], ["starting", "Starting"], ["on_demand", "On Demand"], ["timeshift", "Timeshift"],
  ["looping", "Looping"], ["has_epg", "Has EPG"], ["no_epg", "No EPG"]].map(([value, label]) => ({ value, label }));
const enabledFilter = { key: "enabled", label: "Qualquer estado", options: [{ value: "true", label: "Ativado" }, { value: "false", label: "Desativado" }] };
const CONTAINERS = ["mp4", "mkv", "avi", "ts", "m4v", "mov", "webm"].map((v) => ({ value: v, label: v }));
const cleanList = (a) => (a || []).map((s) => s.trim()).filter(Boolean);

/* TV guide of one channel, like XUI: guide source → guide channel → language */
function StreamGuide({ v, set }) {
  const [sources, setSources] = useState([]);
  const [q, setQ] = useState("");
  const [opts, setOpts] = useState([]);
  const [open, setOpen] = useState(false);
  const [langs, setLangs] = useState([]);
  const [now, setNow] = useState(null);
  const src = v.epg_source_id || "";
  useEffect(() => { api("/admin/epg_sources", { query: { per_page: 500 } }).then((r) => setSources(r.rows || r)).catch(() => {}); }, []);
  useEffect(() => {
    const t = setTimeout(() => api("/admin/epg/channels", { query: { q, source: src || 0 } }).then(setOpts).catch(() => {}), 250);
    return () => clearTimeout(t);
  }, [q, src]);
  useEffect(() => {
    setLangs([]);
    if (src && v.epg_channel_id) api("/admin/epg/langs", { query: { source: src, channel: v.epg_channel_id } }).then(setLangs).catch(() => {});
  }, [src, v.epg_channel_id]);
  useEffect(() => {
    setNow(null);
    if (v.epg_channel_id) api("/admin/epg/channels", { query: { q: v.epg_channel_id, source: src || 0 } })
      .then((r) => setNow(r.find((o) => o.channel_id === v.epg_channel_id) || false)).catch(() => {});
  }, [src, v.epg_channel_id]);
  const pick = (ch) => { set("epg_channel_id", ch); set("epg_lang", ""); setQ(""); setOpen(false); };
  return (
    <div className="space-y-2" data-testid="stream-guide">
      <div className="grid sm:grid-cols-[1fr_1fr_140px] gap-2">
        <select data-testid="field-epg_source_id" value={src} onChange={(e) => { set("epg_source_id", e.target.value ? Number(e.target.value) : null); set("epg_lang", ""); }}
          className="h-9 rounded-md bg-slate-900 border border-white/10 px-2 text-sm">
          <option value="">Qualquer guia (automático)</option>
          {sources.map((s) => <option key={s.id} value={s.id}>{s.name}{s.channel_count != null ? ` · ${s.channel_count} channels` : ""}</option>)}
        </select>
        <div className="relative">
          <Input data-testid="field-epg_channel_id" placeholder={v.epg_channel_id ? "Search to change…" : "Search a guide channel…"} value={q}
            onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 200)} />
          {open && opts.length > 0 && (
            <div className="absolute z-40 mt-1 w-full min-w-[280px] max-h-64 overflow-y-auto rounded-lg border border-white/10 bg-slate-900 shadow-xl" data-testid="stream-guide-results">
              {opts.map((o) => (
                <button type="button" key={`${o.source_id}-${o.channel_id}`} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(o.channel_id)} data-testid={`stream-guide-pick-${o.source_id}-${o.channel_id}`}
                  className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-white/5 transition-colors">
                  {o.icon ? <img src={o.icon} alt="" className="w-5 h-5 object-contain" /> : <span className="w-5 h-5" />}
                  <span className="min-w-0"><span className="block text-xs truncate">{o.display_name}</span><span className="block text-[10px] font-mono text-slate-500 truncate">{o.channel_id}{src ? "" : ` · ${o.source_name}`}</span></span>
                </button>
              ))}
            </div>
          )}
        </div>
        <select data-testid="field-epg_lang" value={v.epg_lang || ""} disabled={!langs.length} onChange={(e) => set("epg_lang", e.target.value)}
          className="h-9 rounded-md bg-slate-900 border border-white/10 px-2 text-sm disabled:opacity-50">
          <option value="">{langs.length ? "All languages" : "Language"}</option>
          {langs.map((l) => <option key={l} value={l}>{l}</option>)}
        </select>
      </div>
      {v.epg_channel_id ? (
        <div className="flex items-center gap-2 text-[11px]" data-testid="stream-guide-current">
          {now?.icon && <img src={now.icon} alt="" className="w-4 h-4 object-contain" />}
          <span className="text-slate-300">{now ? now.display_name : now === false ? "Not found in this guide" : "…"}</span>
          <span className="font-mono text-slate-500 truncate">{v.epg_channel_id}</span>
          <button type="button" className="ml-auto text-rose-300 hover:underline" onClick={() => { set("epg_channel_id", ""); set("epg_lang", ""); }} data-testid="stream-guide-clear">Remover</button>
        </div>
      ) : <p className="text-[11px] text-slate-500">Nenhum guia vinculado. Escolha uma fonte para limitar a lista e busque o canal por nome ou id.</p>}
    </div>
  );
}

function DrmKeys({ v, set }) {
  const saved = !!v.id && v.drm_key_count > 0;
  const [st, setSt] = useState(null);
  useEffect(() => { if (v.id) api("/admin/stream_status").then((m) => setSt(m[v.id] || null)).catch(() => {}); }, [v.id]);
  const warn = <DrmWarning st={st} testid="field-drm-warning" inForm />;
  if (v.keys_shown) return (
    <div className="space-y-2">
      {warn}
      <Textarea data-testid="field-drm_keys" value={v.drm_keys ?? ""} rows={3} className="font-mono text-[11px]" placeholder="KID:KEY (hexadecimal), um por linha"
        onChange={(e) => { set("drm_keys", e.target.value); set("drm_keys_clear", saved && !e.target.value.trim()); }} />
      {st?.drm?.kids?.length ? <DrmKids drm={st.drm} testid="field-drm-kids" /> : null}
    </div>
  );
  return (
    <div className="space-y-2">
      {warn}
      <Textarea data-testid="field-drm_keys" value={v.drm_keys ?? ""} disabled={!!v.drm_keys_clear} onChange={(e) => set("drm_keys", e.target.value)}
        placeholder={saved ? `${v.drm_key_count} key(s) saved. Leave empty to keep them, or write new keys to replace them` : "KID:KEY (hexadecimal), one per line"} />
      {saved && <Toggle testid="field-drm_keys_clear" checked={!!v.drm_keys_clear} onChange={(x) => set("drm_keys_clear", x)} label="Remover as chaves salvas" />}
      {st?.drm?.kids?.length ? <DrmKids drm={st.drm} testid="field-drm-kids" /> : null}
    </div>
  );
}

// Advanced > Provider sync (like XC VM / XUI "Sync Title"): the channel follows the name and / or logo of its provider
// channel, checked every 15 minutes. Linked by its import, by its source address (provider link), or chosen here
function ProviderSync({ v, set }) {
  const toast = useToast();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState(null);
  const [busy, setBusy] = useState(false);
  const [names, setNames] = useState({});
  useEffect(() => { api("/admin/providers", { query: { per_page: 500 } }).then((d) => setNames(Object.fromEntries(d.rows.map((p) => [p.id, p.name])))).catch(() => {}); }, []);
  const linked = !!v.provider_id && !!v.provider_ref;
  const search = async () => {
    setBusy(true);
    try { setHits(await api("/admin/stream_provider/search", { method: "POST", body: { q: q.trim() } })); }
    catch (e) { toast(e.message, "err"); setHits(null); }
    setBusy(false);
  };
  const pick = (h) => { set("provider_id", h.provider_id); set("provider_ref", h.ref); setHits(null); setQ(""); };
  const now = async () => {
    try {
      const r = await api(`/admin/streams/${v.id}/sync_provider`, { method: "POST" });
      set("name", r.name); set("logo", r.logo); set("provider_id", r.provider_id); set("provider_ref", r.provider_ref);
      toast(r.changed ? "Updated from the provider" : "Already the same as at the provider");
    } catch (e) { toast(e.message, "err"); }
  };
  return (
    <div className="space-y-2.5" data-testid="provider-sync">
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        <Toggle testid="field-sync_name" checked={!!v.sync_name} onChange={(x) => set("sync_name", x)} label="Nome segue o provedor" />
        <Toggle testid="field-sync_logo" checked={!!v.sync_logo} onChange={(x) => set("sync_logo", x)} label="Logo segue o provedor" />
      </div>
      <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-2" data-testid="provider-sync-link">
        {linked ? (
          <>
            <span>Canal no provedor: <span className="text-slate-200 font-medium">{names[v.provider_id] || `provider #${v.provider_id}`}</span> · ID <span className="font-mono text-slate-200">{v.provider_ref}</span></span>
            <button type="button" className="text-slate-500 hover:text-rose-300 transition-colors" onClick={() => { set("provider_id", null); set("provider_ref", ""); }} data-testid="provider-sync-unlink-btn">unlink</button>
          </>
        ) : <span>Ainda sem vínculo: encontrado no endereço da fonte ao salvar (link do provedor …/USUARIO/SENHA/ID), ou escolha o canal do provedor abaixo.</span>}
      </div>
      <div className="flex gap-2">
        <Input data-testid="provider-sync-search-input" value={q} placeholder="Canal no provedor: nome ou ID" onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (q.trim().length >= 2) search(); } }} />
        <Button icon={Search} onClick={search} disabled={q.trim().length < 2 || busy} data-testid="provider-sync-search-btn">Buscar</Button>
        {v.id && linked && (v.sync_name || v.sync_logo) && <Button icon={RotateCw} onClick={now} data-testid="provider-sync-now-btn">Sincronizar agora</Button>}
      </div>
      {hits && (
        <div className="max-h-56 overflow-y-auto rounded-md border border-white/10 divide-y divide-white/5" data-testid="provider-sync-results">
          {hits.length ? hits.map((h) => (
            <button type="button" key={`${h.provider_id}-${h.ref}`} onClick={() => pick(h)} data-testid={`provider-sync-hit-${h.provider_id}-${h.ref}`}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-white/5 transition-colors">
              {h.poster ? <img src={h.poster} alt="" className="w-6 h-6 shrink-0 object-contain rounded bg-black/30" /> : <div className="w-6 h-6 shrink-0 rounded bg-slate-800" />}
              <span className="flex-1 min-w-0 truncate text-slate-200">{h.name}</span>
              <span className="font-mono text-[11px] text-slate-500 shrink-0">{h.provider_name} · {h.ref}</span>
            </button>
          )) : <p className="p-2 text-xs text-slate-500" data-testid="provider-sync-none">Nenhum canal encontrado nos provedores</p>}
        </div>
      )}
    </div>
  );
}

// Sources > backup sources: the channel found at the providers (name or ID), added as one more source. It goes through
// the channel's proxy like its other sources, or direct when the channel has none
function ProviderBackup({ v, set, lookups }) {
  const toast = useToast();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState(null);
  const [busy, setBusy] = useState(false);
  const srcs = (v.sources || []).map((s) => s.trim()).filter(Boolean);
  const proxy = (lookups?.proxies || []).find((p) => p.id === v.proxy_id)?.name;
  const search = async (text) => {
    const t = text.trim();
    if (t.length < 2) return;
    setQ(t); setBusy(true);
    try { setHits(await api("/admin/stream_provider/search", { method: "POST", body: { q: t } })); }
    catch (e) { toast(e.message, "err"); setHits(null); }
    setBusy(false);
  };
  const have = (h) => srcs.some((s) => new RegExp(`/${h.ref}(\\.[A-Za-z0-9]+)?$`).test(s));
  const add = async (h) => {
    try {
      const r = await api("/admin/stream_provider/link", { method: "POST", body: { provider_id: h.provider_id, ref: h.ref } });
      if (srcs.includes(r.source)) { toast("Already one of the sources", "err"); return; }
      set("sources", [...srcs, r.source]);
      toast(`Source ${srcs.length + 1} added from ${r.provider_name}: save to apply`);
    } catch (e) { toast(e.message, "err"); }
  };
  return (
    <div className="space-y-2" data-testid="provider-backup">
      <div className="flex gap-2">
        <Input data-testid="provider-backup-search-input" value={q} placeholder="Canal nos seus provedores: nome ou ID" onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); search(q); } }} />
        <Button icon={Search} onClick={() => search(q)} disabled={q.trim().length < 2} loading={busy} data-testid="provider-backup-search-btn">Buscar</Button>
        {(v.name || "").trim().length >= 2 && <Button onClick={() => search(v.name)} disabled={busy} data-testid="provider-backup-name-btn" title={`Search “${v.name}” at every provider`}>Este canal</Button>}
      </div>
      <div className="text-[11px] text-slate-400" data-testid="provider-backup-proxy-note">
        {proxy ? <>As fontes adicionadas passam pelo proxy do canal: <span className="text-slate-200">{proxy}</span>.</> : "Added sources go direct: this channel has no proxy (Advanced > Source proxy)."}
      </div>
      {hits && (
        <div className="max-h-56 overflow-y-auto rounded-md border border-white/10 divide-y divide-white/5" data-testid="provider-backup-results">
          {hits.length ? hits.map((h) => {
            const added = have(h);
            return (
              <div key={`${h.provider_id}-${h.ref}`} className="flex items-center gap-2 px-2.5 py-1.5 text-xs" data-testid={`provider-backup-hit-${h.provider_id}-${h.ref}`}>
                {h.poster ? <img src={h.poster} alt="" className="w-6 h-6 shrink-0 object-contain rounded bg-black/30" onError={(e) => (e.target.style.display = "none")} /> : <div className="w-6 h-6 shrink-0 rounded bg-slate-800" />}
                <span className="flex-1 min-w-0 truncate text-slate-200">{h.name}</span>
                <span className="font-mono text-[11px] text-slate-500 shrink-0">{h.provider_name} · {h.ref}</span>
                {added ? <span className="text-[11px] text-emerald-300 shrink-0 w-16 text-right" data-testid={`provider-backup-added-${h.provider_id}-${h.ref}`}>in sources</span>
                  : <Button icon={Plus} onClick={() => add(h)} data-testid={`provider-backup-add-${h.provider_id}-${h.ref}`}>Adicionar</Button>}
              </div>
            );
          }) : <p className="p-2 text-xs text-slate-500" data-testid="provider-backup-none">Nenhum canal encontrado nos provedores</p>}
        </div>
      )}
    </div>
  );
}

// created channel, like XUI: 5/30 - Movie name, next in 12 min
// Live Streams > EPG column, like XC VM: green = the guide has programmes, orange = linked but empty, grey = no guide
const EPG_DOT = {
  available: ["bg-emerald-400", "Guide available: click to see the next 10 programmes"],
  empty: ["bg-amber-400", "Linked to the guide, but it has no programme for this channel"],
  none: ["bg-slate-600", "No guide"],
};

function EpgCell({ r, onOpen }) {
  const st = EPG_DOT[r.epg_state] ? r.epg_state : r.epg_channel_id ? "empty" : "none";
  const [c, t] = EPG_DOT[st];
  const dot = <span className={`inline-block w-2.5 h-2.5 shrink-0 rounded-sm ${c}`} data-testid={`stream-epg-dot-${r.id}`} />;
  if (st !== "available") return <span title={t} data-state={st} data-testid={`stream-epg-${r.id}`} className="inline-flex items-center gap-1.5 font-mono text-[11px] text-slate-500">{dot}{r.epg_channel_id || "—"}</span>;
  return (
    <button type="button" title={t} data-state={st} data-testid={`stream-epg-${r.id}`} onClick={(e) => { e.stopPropagation(); onOpen(r); }}
      className="inline-flex items-center gap-1.5 font-mono text-[11px] text-slate-400 hover:text-slate-100 transition-colors">{dot}{r.epg_channel_id}</button>
  );
}

const hms = (v) => new Date(v).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
const dayOf = (v) => (new Date(v).toDateString() === new Date().toDateString() ? "Today" : new Date(v).toLocaleDateString(undefined, { weekday: "short", day: "2-digit", month: "short" }));

// the next 10 programmes of a channel, like XC VM's EPG window (the guide the apps get: same source and language)
function GuideModal({ stream, onClose }) {
  const [list, setList] = useState(null);
  useEffect(() => {
    setList(null);
    if (stream) api(`/admin/epg/programmes/${stream.id}`).then((l) => setList((l || []).slice(0, 10))).catch(() => setList([]));
  }, [stream]);
  const now = Date.now();
  return (
    <Modal open={!!stream} onClose={onClose} title={`EPG · ${stream?.name || ""}`} testid="stream-guide-modal" wide>
      <div className="text-[11px] font-mono text-slate-500 mb-2" data-testid="stream-guide-channel">{stream?.epg_channel_id}</div>
      {list === null ? <p className="text-xs text-slate-500" data-testid="stream-guide-loading">Carregando o guia…</p>
        : !list.length ? <p className="text-xs text-slate-500" data-testid="stream-guide-empty">Sem programação futura no guia para este canal.</p>
        : (
          <div className="rounded-md border border-white/10 divide-y divide-white/5" data-testid="stream-guide-list">
            {list.map((p, i) => {
              const live = new Date(p.start).getTime() <= now;
              const pct = live ? Math.min(100, ((now - new Date(p.start)) / (new Date(p.end) - new Date(p.start))) * 100) : 0;
              return (
                <div key={i} className={`grid grid-cols-[150px_1fr] gap-3 px-3 py-2 ${live ? "bg-orange-500/10" : ""}`} data-testid={`stream-guide-item-${i}`}>
                  <div className="font-mono text-[11px] text-slate-400 leading-tight">
                    <div>{dayOf(p.start)}</div>
                    <div className="text-slate-200 whitespace-nowrap" data-testid={`stream-guide-time-${i}`}>{hms(p.start)} – {hms(p.end)}</div>
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-100" data-testid={`stream-guide-title-${i}`}>{p.title || "—"}{live && <span className="ml-2 text-[9px] uppercase tracking-wider px-1 py-0.5 rounded bg-orange-500/20 text-orange-300" data-testid="stream-guide-now">Agora</span>}</div>
                    {live && <div className="mt-1 h-1 rounded bg-white/10 overflow-hidden"><div className="h-full bg-orange-400" style={{ width: `${pct}%` }} /></div>}
                    {p.description && <p className="mt-0.5 text-[11px] text-slate-400 line-clamp-2" title={p.description}>{p.description}</p>}
                  </div>
                </div>
              );
            })}
          </div>
        )}
    </Modal>
  );
}

function NowPlaying({ n, id }) {
  if (!n) return null;
  const left = n.duration > 0 ? Math.max(0, Math.ceil((n.duration - n.elapsed) / 60)) : null;
  const span = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}` : `${m} min`);
  const txt = left !== null ? `next in ${left < 1 ? "<1 min" : span(left)}` : `playing for ${span(Math.floor(n.elapsed / 60))}`;
  return (
    <div className="text-[10px] font-mono text-emerald-300/90 truncate max-w-[220px]" title={`${n.index}/${n.total} - ${n.title} · ${txt}`} data-testid={`stream-now-${id}`}>
      {n.index}/{n.total}<span className="text-slate-400" data-testid={`stream-now-left-${id}`}> · {txt}</span> · {n.title}
    </div>
  );
}

const STREAM_TYPES = [{ value: "live", label: "Canal ao vivo" }, { value: "radio", label: "Radio" }, { value: "created", label: "Canal criado (filmes, séries, arquivos em loop)" }];
const notCreated = (v) => v.stream_type !== "created";
const STREAM_TABS = [["details", "Detalhes", FileText], ["sources", "Fontes", ArrowUpDown], ["advanced", "Avançado", SlidersHorizontal], ["epg", "EPG", Tv], ["map", "Map", Layers], ["transcode", "Transcode (beta)", Clapperboard], ["servers", "Servidores", Server]];
const streamFields = (reload) => [
  { key: "name", tab: "details", label: "Nome", required: true },
  { key: "stream_type", tab: "details", label: "Tipo", type: "select", options: STREAM_TYPES, placeholder: undefined, stringValue: true },
  { key: "playlist", tab: "details", full: true, label: "Conteúdo de canal criado", type: "custom", show: (v) => v.stream_type === "created", render: (v, set) => <PlaylistField value={v.playlist || []} onChange={(x) => set("playlist", x)} />, hint: "Tocados um após o outro em loop, na velocidade normal, sem recodificação: use arquivos com os mesmos codecs de vídeo e áudio (TS, MP4 ou MKV). Arquivos e pastas precisam estar nos servidores do canal. Após uma atualização da engine ou um reinício, o canal continua do item que estava tocando." },
  catsField("live", reload),
  { key: "bouquet_ids", label: "Bouquets", type: "custom", full: true, tab: "details", render: (v, set, l) => <BouquetsPick res="streams" id={v.id} value={v.bouquet_ids} set={(x) => set("bouquet_ids", x)} lookups={l} reload={reload} /> },
  { key: "logo", tab: "details", label: "Logo", hint: "Um endereço (https://...) ou um arquivo salvo neste servidor, como no XC VM / XUI: caminho completo, nome ou s:1:/images/nome.png (pastas em Configurações > Playlists & API > Pastas de logos)." },
  { key: "sort", tab: "details", label: "Ordem", type: "number" },
  { key: "enabled", tab: "details", label: "Ativado", type: "toggle", toggleLabel: "Channel is available" },
  { key: "notes", tab: "details", label: "Observações", type: "textarea" },
  { key: "sources", tab: "sources", label: "Fontes (tentadas na ordem)", type: "custom", full: true, required: true, show: notCreated, render: (v, set, l) => <SourceList v={v} set={set} lookups={l} />, hint: "Ao lado de cada fonte: como ela é buscada, apenas enquanto for a que toca (Padrão do canal = o Proxy da fonte da aba Avançado; Direta; um proxy, o grupo dele assumindo; um grupo de proxies, os canais distribuídos entre os proxies dele). Ao vivo: URLs HLS (.m3u8), DASH (.mpd) ou MPEG-TS. Rádio: Icecast / Shoutcast ou áudio HTTP (MP3, AAC), ou uma stream de áudio HLS / TS. Se uma fonte falha, a próxima é usada automaticamente: arraste uma fonte pela alça (ou use as setas) para mudar a ordem. Testar lê cada fonte por alguns segundos no primeiro servidor do canal; o resultado fica sob cada fonte." },
  { key: "provider_backup", tab: "sources", label: "Adicionar uma fonte reserva dos seus provedores", type: "custom", full: true, show: notCreated, render: (v, set, l) => <ProviderBackup v={v} set={set} lookups={l} />, hint: "Busque o canal nos seus provedores (nome ou ID) e adicione às fontes acima: quando as fontes anteriores falharem, a engine passa para ele." },
  { key: "proxy_id", tab: "advanced", label: "Proxy da fonte", type: "select", optionsFrom: proxyOpts, placeholder: "Direta (sem proxy)", show: notCreated, hint: "O padrão das fontes. Cada fonte pode usar a própria configuração (aba Fontes: direta, um proxy ou um grupo de proxies), apenas enquanto for a que toca." },
  { key: "user_agent", tab: "advanced", label: "User agent", placeholder: "Padrão das configurações", show: notCreated },
  { key: "headers", tab: "advanced", label: "Cabeçalhos extra da fonte", type: "textarea", show: notCreated, placeholder: "Referer: https://example.com\nOrigin: https://example.com" },
  { key: "auto_restart", tab: "advanced", label: "Reinício automático", type: "custom", full: true, render: (v, set) => <AutoRestartField value={v.auto_restart} onChange={(x) => set("auto_restart", x)} />, hint: "Como no XUI: o canal reinicia nos dias escolhidos no horário escolhido, no fuso do painel (Configurações). Só reinicia um canal que esteja no ar naquele horário, em todos os servidores que o transmitem; os espectadores permanecem conectados enquanto a fonte religa." },
  { key: "provider_sync", tab: "advanced", label: "Provider sync", type: "custom", full: true, show: notCreated, render: (v, set) => <ProviderSync v={v} set={set} />, hint: "Como no XC VM: o nome e/ou o logo mudam sozinhos quando o provedor os muda (canais de eventos), verificado a cada 15 minutos." },
  { key: "drm_keys", tab: "advanced", label: "ClearKey keys", type: "custom", full: true, show: (v) => v.stream_type !== "created" && v.stream_type !== "radio", render: (v, set) => <DrmKeys v={v} set={set} />, hint: "For encrypted DASH (.mpd) or fMP4 HLS sources. Codecs are kept as they are (H.264, H.265, AAC, AC-3, E-AC-3). The quality, audio tracks and subtitles clients receive are chosen in the Map tab." },
  { key: "epg_channel_id", tab: "epg", label: "Guia de TV", type: "custom", render: (v, set) => <StreamGuide v={v} set={set} /> },
  { key: "tracks", tab: "map", label: "Enviado aos clientes", type: "custom", show: (v) => (v.stream_type || "live") === "live", render: (v, set) => <TracksField v={v} set={set} />, hint: "Clients receive only what is selected here, in HLS and in MPEG-TS. Until you choose: best quality, first audio track, all subtitles offered (off at start in the client's app). Subtitles reach HLS (m3u8) clients only: MPEG-TS cannot carry them." },
  { key: "overlay", tab: "transcode", label: "Transcode in Go (beta)", type: "custom", full: true, show: (v) => (v.stream_type || "live") === "live", render: (v, set) => <TranscodeField v={v} set={set} />, hint: "Beta. O servidor que transmite o canal decodifica a imagem H.264 e recodifica em Go (sem ffmpeg), na resolução, qualidade e taxa de quadros escolhidas aqui, com um logo se você adicionar (enviado uma vez à biblioteca, reutilizável em qualquer canal); o som passa como está. Hardware: num servidor com GPU NVIDIA (NVENC / NVDEC) ou Intel Quick Sync a engine testa no início e usa se o teste passar, senão a CPU (nenhum dos seus servidores tem uma hoje; o suporte a GPU ainda não foi testado num cartão real). Um processo por canal, compartilhado por todos os espectadores dele. CPU por canal (medido): cerca de 1 núcleo para 360p, 2 para 480p, 5 para um canal 1080p em 576p, 6 em 720p, 10+ em 1080p; 25 ou 30 fps reduz à metade em canais de 50/60 fps. Núcleos por canal e o limite de CPU ficam em Configurações > Streaming: se o servidor atrasar ou a CPU passar do limite, o canal toca como vem e a transcodificação é tentada depois. Faixas de legenda e teletexto não são enviadas enquanto está ligado. Aplica sem reiniciar o canal." },
  { key: "server_ids", tab: "servers", label: "Servidores & árvore", type: "custom", hint: "Escolha um ou mais servidores; os espectadores vão ao menos carregado. Cada servidor pega a stream da fonte ou por outro servidor (loopback).", render: (v, set, lk) => <ServerTree value={v} set={set} lookups={lk || {}} /> },
  { key: "on_demand", tab: "servers", label: "Sob demanda", type: "toggle", toggleLabel: "Stop when nobody watches", hint: "Desligado (padrão): o canal fica ao vivo 24/7. Ligado: inicia no primeiro espectador e sai do ar após o tempo de ociosidade nas Configurações (60 s por padrão)." },
  { key: "tv_archive", tab: "servers", label: "Timeshift", type: "custom", render: (v, set, lk) => <TimeshiftField value={v} set={set} lookups={lk || {}} /> },
];

// menu Created Channels (like XUI): the same list, only created channels
export const CreatedChannels = () => <Streams created />;

// XC VM's speed (ffmpeg's): media sent per second of real time since the source connected; the slowest server shows
function StreamSpeed({ r, servers }) {
  const v = r._st?.speed;
  if (typeof v !== "number") return <span className="font-mono text-slate-600" data-testid={`stream-speed-${r.id}`}>—</span>;
  const tone = v < 0.8 ? "text-red-400" : v < 0.95 ? "text-amber-300" : v > 1.5 ? "text-amber-300" : v > 1.1 ? "text-sky-300" : "text-emerald-300";
  const per = (r._st.nodes || []).filter((n) => typeof n.speed === "number");
  const name = (id) => (servers || []).find((s) => s.id === id)?.name || `#${id}`;
  const title = [`Like XC VM: 1.00x = real time, below 0.95x the source does not keep up${v > 1.5 ? ", far above: the source sends faster than real time (players may skip or freeze)" : v > 1.1 ? ", above: catching up" : ""}`,
    ...(per.length > 1 ? per.map((n) => `${name(n.id)}: ${n.speed.toFixed(2)}x`) : [])].join("\n");
  return <span className={`font-mono font-medium ${tone}`} title={title} data-testid={`stream-speed-${r.id}`}>{v.toFixed(2)}x</span>;
}

export function Streams({ created = false }) {
  const toast = useToast();
  const [lk, reloadLk] = useLookups();
  const fields = useMemo(() => streamFields(reloadLk), [reloadLk]);
  const srvName = (id) => (lk.servers || []).find((x) => x.id === id)?.name || `Server ${id}`;
  const [st, setSt] = useState({});
  usePoll(() => api("/admin/stream_status").then(setSt).catch(() => {}), 3000);
  const decorate = useCallback((rows) => rows.map((r) => ({ ...r, _st: st[r.id] })), [st]);
  // Restart: "restarting" until the engine shows it playing again from its first source (15 s at most)
  const [restarting, setRestarting] = useState({});
  const control = async (r, action, reload) => {
    try {
      await api(`/admin/streams/${r.id}/control`, { method: "POST", body: { action } });
      if (action === "restart") setRestarting((x) => ({ ...x, [r.id]: Date.now() }));
      toast(action === "restart" ? `${r.name}: restarting from its first source` : `${r.name}: ${action}`);
      reload?.();
    } catch (e) { toast(e.message, "err"); }
  };
  const halted = (r) => r.stopped && r.always_on;
  const isRestarting = (r) => {
    const t = restarting[r.id], since = (Date.now() - t) / 1000;
    return !!t && since < 15 && !(r._st?.status === "online" && r._st.uptime != null && r._st.uptime <= since + 1 && since > 1);
  };
  const status = (r) => (!r.enabled ? "disabled" : halted(r) ? "stopped" : isRestarting(r) ? "restarting" : r._st ? r._st.status : "idle");
  const [probe, setProbe] = useState(null);
  const [guide, setGuide] = useState(null);
  const [bulkMap, setBulkMap] = useState(null);
  // Restarts column: window kept as a preference of this browser ("" = Settings > Streaming)
  const [win, setWinState] = useState(() => localStorage.getItem("np_restart_window") || "");
  const setWin = (v) => { setWinState(v); if (v) localStorage.setItem("np_restart_window", v); else localStorage.removeItem("np_restart_window"); };
  const [rs, setRs] = useState(null);
  return (
    <>
    <RestartDetails stream={rs} window={win} onClose={() => setRs(null)} />
    <ResourcePage testid={created ? "created-page" : "streams-page"} urlKeys={["provider_id", "problem"]} baseQuery={win || created ? { ...(win ? { restarts_window: win } : {}), ...(created ? { stream_type: "created" } : {}) } : undefined}
      title={created ? "Created Channels" : "Live Streams"} endpoint="/admin/streams"
      sub={created ? "Movies, episodes and files played one after the other in a loop, like a live channel. A channel can be in several categories and bouquets." : "Channels are live 24/7 by default. On-demand channels go offline after the idle delay without viewers."}
      lookups={lk} fields={fields} formTabs={STREAM_TABS} createLabel={created ? "Add created channel" : "Add stream"} modalWide decorate={decorate}
      onSaved={(saved, edit) => saveBouquets("streams", saved, edit)}
      bulkExtra={(sel, done) => <><AddToBouquet kind="live" ids={sel} done={done} bouquets={lk.bouquets} /><Button icon={Layers} onClick={() => setBulkMap({ ids: sel, done })} data-testid="bulk-map-btn">Map</Button></>}
      defaults={{ stream_type: created ? "created" : "live", playlist: [], enabled: true, on_demand: false, sources: [""], sort: 0, server_ids: [1], server_tree: {}, tree_fallback: false, tv_archive: false, tv_archive_days: 0, archive_server_id: null, tracks: {} }}
      toForm={(r) => ({ ...r, on_demand: !r.always_on, keys_shown: r.drm_keys !== undefined })}
      footerExtra={(edit, set) => edit.id ? <Toggle checked={!!edit.form.restart_on_edit} onChange={(v) => set("restart_on_edit", v)} testid="form-restart-on-edit"
        label={<span title="Como no XUI: ligado, o canal reinicia ao salvar. Desligado, ele continua tocando e as mudanças valem na próxima reinicialização">Reiniciar ao salvar</span>} /> : null}
      toBody={({ on_demand, drm_key_count, keys_shown, category_name, provider_name, proxy_name, probe: _p, _st, bouquet_ids: _b, ...f }) => ({ ...f, always_on: !on_demand,
        category_ids: (f.category_ids || []).filter((c) => c !== f.category_id), sources: f.stream_type === "created" ? [] : cleanList(f.sources), playlist: f.stream_type === "created" ? f.playlist || [] : [] })}
      filters={[catFilter("live"), serverFilter("No servers"), { key: "state", label: "Sem filtro", options: STREAM_STATES },
        { key: "problem", label: "Todos os canais", options: [{ value: "1", label: "Canais com problema (reinícios)" }] },
        ...(created ? [] : [{ key: "stream_type", label: "Todos os tipos", options: STREAM_TYPES.map((t) => ({ value: t.value, label: t.value === "created" ? "Created channel" : t.label })) }]), enabledFilter,
        { key: "resolution", type: "text", label: "Resolução", w: "w-24" }, { key: "video", type: "text", label: "Vídeo", w: "w-24" }, { key: "audio", type: "text", label: "Áudio", w: "w-24" }]}
      columns={[
        { key: "id", label: "ID", sort: true, render: (r) => <span className="font-mono text-slate-500">{r.id}</span> },
        { key: "name", label: "Nome", sort: true, render: (r) => (
          <div className="flex items-center gap-2">{r.logo ? <img src={imgSrc(r.logo)} alt="" className="w-6 h-6 shrink-0 object-contain rounded bg-black/30" /> : <div className="w-6 h-6 shrink-0 rounded bg-slate-800" />}<div className="min-w-0"><span className="font-medium">{r.name}</span><AdaptiveBadge r={r} />{r.stream_type && r.stream_type !== "live" ? <span data-testid={`stream-type-${r.id}`} className={r.stream_type === "radio" ? "ml-1.5 text-[9px] uppercase tracking-wider px-1 py-0.5 rounded bg-amber-500/15 text-amber-300" : "ml-1.5 text-[9px] uppercase tracking-wider px-1 py-0.5 rounded bg-orange-500/15 text-orange-300"}>{r.stream_type}</span> : null}{infoLine(r._st?.info) || r._st?.tracks ? <div className="text-[10px] font-mono text-slate-500 truncate max-w-[220px]" data-testid={`stream-info-${r.id}`} title={[infoLine(r._st?.info), r._st?.tracks].filter(Boolean).join("\n")}>{infoLine(r._st?.info) || r._st.tracks}</div> : null}<NowPlaying n={r._st?.now} id={r.id} /></div></div>) },
        { key: "category_name", label: "Categoria", sort: true, prio: 75, render: catLink },
        { key: "status", label: "Situação", sort: true, render: (r) => <StreamStatus r={r} value={status(r)} onOpen={setRs} /> },
        { key: "servers", label: "Servidores", sort: true, prio: 70, render: (r) => <Go to="/servers" testid={`stream-servers-${r.id}`} className="text-[11px] font-mono text-slate-400">{(r.server_ids || []).map((i) => ((lk.servers || []).find((s) => s.id === i)?.name || `#${i}`) + ((r.server_tree || {})[String(i)] ? ` ← ${(lk.servers || []).find((s) => s.id === r.server_tree[String(i)])?.name || "#" + r.server_tree[String(i)]}` : "")).join(", ") || "—"}</Go> },
        { key: "mode", label: "Modo", sort: true, prio: 80, render: (r) => <span data-testid={`stream-mode-${r.id}`} className={r.always_on ? "text-[11px] font-mono text-emerald-300" : "text-[11px] font-mono text-amber-300"}>{r.always_on ? "24/7" : "On demand"}{r.tv_archive ? <span className="ml-1.5 text-purple-300" data-testid={`stream-timeshift-${r.id}`}>· TS {r.tv_archive_days}d</span> : null}{restartOn(r.auto_restart) ? <span className="ml-1.5 text-sky-300" title={`Scheduled restart: ${restartText(r.auto_restart)}`} data-testid={`stream-autorestart-${r.id}`}>· <RotateCw size={10} className="inline -mt-0.5" /> {r.auto_restart.at}</span> : null}</span> },
        { key: "viewers", label: "Espectadores", sort: true, prio: 60, render: (r) => <span className="font-mono text-orange-300" data-testid={`stream-viewers-${r.id}`}>{r._st?.viewers ?? 0}</span> },
        { key: "bps", label: "Bitrate", sort: true, prio: 85, render: (r) => <span className="font-mono text-slate-400" data-testid={`stream-bitrate-${r.id}`}>{r._st ? fmt.kbps(r._st.bps) : "—"}</span> },
        { key: "speed", label: "Speed", sort: true, prio: 62, render: (r) => <StreamSpeed r={r} servers={lk.servers} /> },
        { key: "restarts", label: "Reinícios", sort: true, prio: 65, render: (r) => <RestartCount r={r} onOpen={setRs} /> },
        { key: "uptime", label: "Uptime", sort: true, prio: 90, render: (r) => <span className="font-mono text-slate-400" data-testid={`stream-uptime-${r.id}`}>{r._st?.uptime ? fmt.dur(r._st.uptime) : "—"}</span> },
        { key: "src", label: "Fonte", sort: true, sortKey: "source", prio: 95, render: (r) => <span className="font-mono text-slate-400" title={r._st?.error || ""} data-testid={`stream-source-${r.id}`}>{r._st ? `${r._st.source}/${r._st.sources}` : `${(r.sources || []).length}`}<BackupBadge st={r._st} id={r.id} srv={srvName} />{r.clearkey ? <span data-testid={`stream-direct-${r.id}`} className="ml-1.5 text-[11px] text-teal-300" title="ClearKey channel">Fonte direta</span> : srcProvider(r) ? <Go to="/providers" testid={`stream-provider-${r.id}`} className="ml-1.5 text-[11px] text-amber-300">{srcProvider(r)}</Go> : null}{r.proxy_name ? <Go to={`/proxies?open=${r.proxy_id}`} testid={`stream-proxy-${r.id}`} className="ml-1.5 text-[10px] text-purple-300">via {r.proxy_name}</Go> : null}</span> },
        { key: "epg", label: "EPG", sort: true, sortKey: "epg_channel_id", prio: 100, render: (r) => <EpgCell r={r} onOpen={setGuide} /> },
      ].filter((c) => !created || (c.key !== "src" && c.key !== "epg"))}
      expand={(r) => <StreamDetails r={r} lookups={lk} onProbe={() => setProbe(r)} />}
      header={(ctx) => <><RestartWindow value={win} onChange={setWin} /><Button icon={Layers} onClick={() => setBulkMap({ ids: [], done: ctx.reload })} data-testid="bulk-map-category-btn">Mapear uma categoria</Button>
        <ProbeModal open={!!probe} body={{ stream_id: probe?.id }} title={`Stream information · ${probe?.name || ""}`} onClose={() => setProbe(null)} />
        <GuideModal stream={guide} onClose={() => setGuide(null)} /></>}
      rowActions={(r, ctx) => (
        <>
          <PreviewBtn kind="live" r={r} />
          {r.stream_type !== "created" && <IconBtn icon={Gauge} title="Informações da stream" data-testid={`stream-probe-${r.id}`} onClick={() => setProbe(r)} />}
          <IconBtn icon={RotateCw} title="Reiniciar (da primeira fonte, os espectadores permanecem conectados)" data-testid={`stream-restart-${r.id}`} onClick={() => control(r, "restart", ctx.reload)} />
          {r.enabled && !halted(r)
            ? <IconBtn icon={Square} title={r.always_on ? "Stop (stays stopped until Start)" : "Stop (back to idle, starts with the next viewer)"} tone="danger" data-testid={`stream-stop-${r.id}`} onClick={() => control(r, "stop", ctx.reload)} />
            : <IconBtn icon={Play} title={r.enabled ? "Start" : "Enable & start"} tone="success" data-testid={`stream-start-${r.id}`} onClick={() => control(r, "start", ctx.reload)} />}
        </>
      )}
    />
    {bulkMap && <BulkMap open ids={bulkMap.ids} cats={catOpts("live")(lk)} onClose={() => setBulkMap(null)} onDone={() => { bulkMap.done(); setBulkMap(null); }} />}
    </>
  );
}

// like XC VM: Details / Information / Advanced / Servers
const VOD_TABS = [["details", "Detalhes", FileText], ["info", "Information", Film], ["advanced", "Avançado", SlidersHorizontal], ["servers", "Servidores", Server]];
const catsField = (kind, reload) => ({ key: "category_id", label: "Categorias", type: "custom", tab: "details", full: true,
  render: (v, set, l) => <CategoriesPick kind={kind} v={v} set={set} lookups={l} reload={reload} />, hint: kind === "live" ? "The first one is the main category; apps list the channel in each of them. Type a new name to create it." : "The first one is the main category; the title is also listed in the others. Type a new name to create it." });
const langField = { key: "tmdb_language", label: "Idioma do TMDB", type: "select", options: TMDB_LANGS, stringValue: true, placeholder: "Configuração do painel", tab: "details", hint: "Idioma das informações do TMDB deste título" };
const posterFields = [{ key: "poster", label: "Poster", full: true, tab: "info", hint: "Um endereço (https://...) ou um arquivo salvo neste servidor, como no XC VM / XUI: caminho completo, nome ou s:1:/images/nome.png (pastas em Configurações > Playlists & API > Pastas de logos)." }, { key: "plot", label: "Plot", type: "textarea", full: true, tab: "info" }];
// subtitles typed or picked on a server ("Movie.fr.srt" -> fr)
const subsField = (tab) => ({ key: "subtitles", label: "Legendas", type: "custom", full: true, tab, hint: "SRT ou WebVTT, enviados aos apps como WebVTT. Pastas monitoradas adicionam automaticamente arquivos Filme.pt.srt / Filme.srt encontrados junto ao vídeo.",
  render: (v, set, l) => <div className="space-y-2"><SubtitlesField value={v.subtitles || []} onChange={(x) => set("subtitles", x)} />
    <SubBrowse servers={l.servers} server={v.server_id} onPick={(p) => { const lang = (p.match(/\.([a-z]{2,3})\.(srt|vtt)$/i) || [])[1] || ""; set("subtitles", [...(v.subtitles || []), { lang, label: lang, path: p }]); }} /></div> });
const serversField = { key: "server_ids", label: "Servidores", type: "custom", full: true, tab: "servers", render: (v, set, l) => <VodServers v={v} set={set} lookups={l} /> };
const infoFields = (series) => [
  { key: "original_name", label: "Título original", tab: "info" },
  { key: "release_date", label: "Data de lançamento", type: "date", tab: "info" },
  { key: "rating", label: "Rating (0-10)", type: "number", step: "0.1", tab: "info" },
  series ? { key: "episode_run_time", label: "Duração do episódio (minutos)", type: "number", tab: "info" } : { key: "duration_min", label: "Duração (minutos)", type: "number", tab: "info" },
  { key: "genre", label: "Genre", tab: "info" },
  { key: "age_rating", label: "Age rating", tab: "info", placeholder: "PG-13, 13+..." },
  { key: "country", label: "País", tab: "info" },
  { key: "director", label: series ? "Created by" : "Director", tab: "info" },
  { key: "cast_names", label: "Cast", full: true, tab: "info" },
  { key: "trailer", label: "YouTube trailer", tab: "info", placeholder: "chave de vídeo ou link do YouTube" },
  { key: "backdrop", label: "Backdrop", full: true, tab: "info", hint: "Um endereço (https://...) ou um arquivo salvo neste servidor, como no XC VM / XUI: caminho completo, nome ou s:1:/images/nome.png (pastas em Configurações > Playlists & API > Pastas de logos)." },
];
const directField = { key: "direct_source", label: "Fonte direta", type: "toggle", toggleLabel: "Apps play the source URL directly", tab: "advanced",
  hint: "Como no XC VM: o espectador vai direto à fonte (sem tráfego pelos seus servidores, sem conexão contada). Só fontes URL." };
const infoBody = (f) => ({ ...f, trailer: ytKey(f.trailer), category_ids: (f.category_ids || []).filter((c) => c !== f.category_id) });

const vodSource = [
  { key: "proxy_id", label: "Proxy da fonte", type: "select", optionsFrom: proxyOpts, placeholder: "Direta (sem proxy)" },
];

// menu "Import a folder" / "Import an M3U list" (?import=folder|m3u)
const importHeader = (kind, lk, imp) => (ctx) => <><M3uImport lookups={lk} onDone={ctx.reload} trigger={imp?.v === "m3u" ? imp : null} />
  <FolderImport kind={kind} lookups={lk} onDone={ctx.reload} trigger={imp?.v === "folder" ? imp : null} /></>;

export function Movies() {
  const [lk, reloadLk] = useLookups();
  const [rk, setRk] = useState(0);
  const imp = useUrlAction("import");
  return (
    <ResourcePage testid="movies-page" urlKeys={["provider_id", "watch_folder_id"]} title="Filmes" endpoint="/admin/movies" lookups={lk} createLabel="Add movie" modalWide reloadKey={rk}
      bulkExtra={(sel, done) => <AddToBouquet kind="movie" ids={sel} done={done} bouquets={lk.bouquets} />}
      defaults={{ enabled: true, container: "auto" }}
      header={importHeader("movie", lk, imp)}
      rowActions={(r) => <PreviewBtn kind="movie" r={r} />}
      onSaved={(saved, edit) => saveBouquets("movies", saved, edit)}
      filters={[catFilter("movie"), serverFilter("No server (URL source)"), enabledFilter]}
      formTabs={VOD_TABS}
      fields={[
        { key: "tmdb", label: "Preencher do TMDB", type: "custom", full: true, render: (v, set) => <TmdbSearch type="movie" value={v} set={set} />, tab: "details" },
        { key: "name", label: "Título", required: true, tab: "details" },
        { key: "year", label: "Ano", type: "number", tab: "details" },
        langField,
        { key: "source", label: "Fonte: link ou arquivo num servidor", required: true, full: true, type: "custom", render: (v, set, l) => <SourceField v={v} set={set} lookups={l} kind="movie" onFolderDone={() => setRk((x) => x + 1)} />, tab: "details",
          hint: "Servidor: escolha um arquivo, ou \"Add all the movies of this folder\" (with or without its sub folders)." },
        catsField("movie", reloadLk),
        { key: "bouquet_ids", label: "Bouquets", type: "custom", full: true, render: (v, set, l) => <BouquetsPick res="movies" id={v.id} value={v.bouquet_ids} set={(x) => set("bouquet_ids", x)} lookups={l} reload={reloadLk} />, tab: "details" },
        { key: "enabled", label: "Ativado", type: "toggle", toggleLabel: "Available to lines", tab: "details" },
        ...posterFields,
        ...infoFields(false),
        directField,
        { key: "container", label: "Container", type: "custom", render: (v, set) => <ContainerPick form={v} set={set} options={CONTAINERS} />, tab: "advanced" },
        ...vodSource.map((f) => ({ ...f, tab: "advanced" })),
        { key: "user_agent", label: "User agent", tab: "advanced" },
        { key: "headers", label: "Cabeçalhos extra da fonte", type: "textarea", tab: "advanced" },
        subsField("advanced"),
        serversField,
      ]}
      toBody={({ category_name, provider_name, server_name, watch_folder_name, proxy_name, recording_id, tmdb: _t, bouquet_ids: _b, ...f }) => ({ ...infoBody(f), subtitles: cleanSubs(f.subtitles) })}
      columns={[
        { key: "id", label: "ID", sort: true, render: (r) => <span className="font-mono text-slate-500">{r.id}</span> },
        { key: "name", label: "Título", sort: true, render: (r) => (
          <div className="flex items-center gap-2">{r.poster ? <img src={imgSrc(r.poster)} alt="" className="w-6 h-9 object-cover rounded" /> : <div className="w-6 h-9 rounded bg-slate-800" />}<span className="font-medium">{r.name}</span></div>) },
        { key: "category_name", label: "Categoria", render: catLink },
        { key: "year", label: "Ano", sort: true },
        { key: "origin", label: "Fonte", render: (r) => r.recording_id ? <Go to="/recordings" testid={`movie-origin-${r.id}`} className="text-[11px] font-mono text-rose-300">recording{r.server_name ? ` · ${r.server_name}` : ""}</Go> : /^(\/|file:\/\/)/.test(r.source || "") && !r.watch_folder_id ? <span data-testid={`movie-origin-${r.id}`} className="text-[11px] font-mono text-emerald-300">file{r.server_name ? ` · ${r.server_name}` : ""}</span> : r.server_name ? <Go to="/watch-folders" testid={`movie-origin-${r.id}`} className="text-[11px] font-mono text-emerald-300">file · {r.server_name}</Go> : r.provider_name ? <Go to="/providers" testid={`movie-origin-${r.id}`} className="text-[11px] font-mono text-purple-300">{r.provider_name}</Go> : <span className="text-[11px] text-slate-500">URL</span> },
        { key: "container", label: "Tipo", render: (r) => <span className="font-mono uppercase text-[11px] text-slate-400">{r.container}</span> },
        { key: "enabled", label: "Estado", render: (r) => <Status value={r.enabled ? "enabled" : "disabled"} /> },
      ]}
    />
  );
}

/* Add series from a provider: its info now, its episodes once saved */
function SeriesProvider({ v, set, lookups }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState(null);
  const fill = (k, x) => { if (x != null && x !== "" && !v[k]) set(k, x); };
  return (
    <div className="space-y-1">
      <Button icon={Search} onClick={() => setOpen(true)} data-testid="series-provider-btn">Escolher uma série de um provedor</Button>
      {picked && <p className="text-[11px] text-emerald-300" data-testid="series-provider-picked">{picked.name}: {picked.episodes.length} episode(s) will be added when you save</p>}
      <ProviderPick open={open} onClose={() => setOpen(false)} kind="series" providers={lookups.providers} initial={v.name}
        onPick={(d) => { setPicked(d); set("provider_id", d.provider_id); set("provider_ref", d.provider_ref); ["name", "poster", "plot", "genre", "year", "rating"].forEach((k) => fill(k, d[k])); }} />
    </div>
  );
}

/* seasons (name, summary, poster) and episode titles / plots / images / ratings / dates from TMDB */
function EpisodesTmdb({ series, reload }) {
  const toast = useToast();
  const [busy, setBusy] = useState("");
  const run = async (refresh) => {
    setBusy(refresh ? "refresh" : "fill");
    try {
      const r = await api(`/admin/series/${series.id}/tmdb`, { method: "POST", body: { refresh } });
      toast(`TMDB: ${r.name} · ${r.seasons} season(s), ${r.episodes} episode(s) updated`);
      reload();
    } catch (e) { toast(e.message, "err"); }
    setBusy("");
  };
  return (
    <>
      <Button icon={Search} loading={busy === "fill"} onClick={() => run(false)} data-testid="episodes-tmdb-fill-btn" title="Preencher as informações vazias de temporadas e episódios">Informações do TMDB</Button>
      <Button icon={RotateCw} loading={busy === "refresh"} onClick={() => run(true)} data-testid="episodes-tmdb-refresh-btn" title="Substituir as informações pelas do TMDB">Substituir pelas informações do TMDB</Button>
    </>
  );
}

// the series of an episode form (Add episode from the menu: picked in the form)
const seriesCache = {};
function WithSeries({ id, children }) {
  const [s, setS] = useState(seriesCache[id] || null);
  useEffect(() => {
    if (!id) { setS(null); return; }
    if (seriesCache[id]) { setS(seriesCache[id]); return; }
    api(`/admin/series/${id}`).then((r) => { seriesCache[id] = r; setS(r); }).catch(() => setS(null));
  }, [id]);
  if (!id) return <p className="text-[11px] text-slate-500" data-testid="episode-series-first">Escolha a série primeiro.</p>;
  return s ? children(s) : <p className="text-[11px] text-slate-500">Carregando as séries…</p>;
}

// Add / edit episode like XC VM: Details / Information / Advanced / Servers; series = the series, or null to pick it in the form
const episodeFields = (series) => {
  const withS = (v, fn) => (series ? fn(series) : <WithSeries id={v.series_id}>{fn}</WithSeries>);
  return [
    ...(series ? [] : [
      { key: "series_id", label: "Séries", type: "custom", required: true, full: true, tab: "details", show: (v) => !v.id, hint: "Como no XC VM: a série a que este episódio pertence",
        render: (v, set) => <LookupSelect endpoint="/admin/series" placeholder="Digite o nome da série…" value={v.series_id ? String(v.series_id) : ""} onChange={(x) => set("series_id", x ? Number(x) : null)} testid="episode-series-pick" /> },
      { key: "series_name", label: "Séries", type: "custom", full: true, tab: "details", show: (v) => !!v.id, render: (v) => <span className="text-sm text-slate-200" data-testid="episode-series-name">{v.series_name}</span> },
    ]),
    { key: "season", label: "Temporada", type: "number", required: true, tab: "details" },
    { key: "episode", label: "Episódio", type: "number", required: true, tab: "details" },
    { key: "tmdb_ep", label: "Preencher do TMDB", type: "custom", full: true, tab: "details", render: (v, set) => withS(v, (sr) => <EpisodeTmdb v={v} set={set} series={sr} />) },
    { key: "title", label: "Título", full: true, tab: "details" },
    { key: "source", label: "Fonte: link ou arquivo num servidor", required: true, full: true, type: "custom", tab: "details", render: (v, set, l) => withS(v, (sr) => <SourceField v={v} set={set} lookups={l} kind="episode" series={sr} />) },
    { key: "enabled", label: "Ativado", type: "toggle", tab: "details" },
    { key: "image", label: "Image", full: true, tab: "info", hint: "Um endereço (https://...) ou um arquivo salvo neste servidor, como no XC VM / XUI: caminho completo, nome ou s:1:/images/nome.png (pastas em Configurações > Playlists & API > Pastas de logos)." },
    { key: "plot", label: "Plot", type: "textarea", full: true, tab: "info" },
    { key: "release_date", label: "Data de exibição", type: "date", tab: "info" },
    { key: "duration_min", label: "Duração (minutos)", type: "number", tab: "info" },
    { key: "rating", label: "Rating (0-10)", type: "number", step: "0.1", tab: "info" },
    directField,
    { key: "container", label: "Container", type: "custom", tab: "advanced", render: (v, set) => <ContainerPick form={v} set={set} options={CONTAINERS} /> },
    ...vodSource.map((f) => ({ ...f, tab: "advanced" })),
    subsField("advanced"),
    serversField,
  ];
};
const episodeBody = ({ series_name, server_names, proxy_name, server_name, tmdb_ep: _t, ...f }) => ({ ...f, subtitles: cleanSubs(f.subtitles) });
const EP_DEFAULTS = { season: 1, episode: 1, enabled: true, container: "auto", server_ids: [] };
const epCol = { key: "se", label: "Ep", render: (r) => <span className="font-mono text-orange-300">S{String(r.season).padStart(2, "0")}E{String(r.episode).padStart(2, "0")}</span> };
const epTitleCol = { key: "title", label: "Título", render: (r) => (
  <div className="flex items-center gap-2">{r.image ? <img src={r.image} alt="" className="w-12 h-7 object-cover rounded" /> : <div className="w-12 h-7 rounded bg-slate-800" />}<span>{r.title}</span></div>) };
const epTail = [
  { key: "container", label: "Tipo", render: (r) => <span className="font-mono uppercase text-[11px] text-slate-400">{r.container}</span> },
  { key: "enabled", label: "Estado", render: (r) => <Status value={r.enabled ? "enabled" : "disabled"} /> },
];

function Episodes({ series, onClose }) {
  const [lk] = useLookups();
  return (
    <Modal open={!!series} onClose={onClose} title={`Episodes · ${series?.name || ""}`} wide testid="episodes-modal">
      {series && (
        <ResourcePage compact testid="episodes-list" title={`${series.name}`} endpoint="/admin/episodes" baseQuery={{ series_id: series.id }} perPage={200}
          lookups={lk} createLabel="Add episode" defaults={{ ...EP_DEFAULTS, series_id: series.id }} formTabs={VOD_TABS}
          header={(ctx) => <><SeasonAdd series={series} lookups={lk} reload={ctx.reload} /><EpisodesTmdb series={series} reload={ctx.reload} /></>}
          fields={episodeFields(series)} toBody={episodeBody} columns={[epCol, epTitleCol, ...epTail]}
          rowActions={(r) => <PreviewBtn kind="episode" r={r} />}
        />
      )}
    </Modal>
  );
}

/* Episodes page (XC VM "Manage Episodes"): pick a series to add a whole season or fill it from TMDB */
function SeriesTools({ lookups, reload }) {
  const [id, setId] = useState("");
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="episodes-series-tools">
      <LookupSelect className="w-56" endpoint="/admin/series" placeholder="Séries de uma temporada inteira…" value={id} onChange={setId} testid="episodes-season-series" />
      {id && <WithSeries id={Number(id)}>{(s) => <><SeasonAdd series={s} lookups={lookups} reload={reload} /><EpisodesTmdb series={s} reload={reload} /></>}</WithSeries>}
    </div>
  );
}

export function EpisodesAll() {
  const [lk] = useLookups();
  const [sp] = useSearchParams();
  return (
    <ResourcePage testid="episodes-page" title="Episódios" sub="Todos os episódios de todas as séries. Adicionar episódio: escolha a série, depois a fonte, informações e servidores, como no XC VM."
      endpoint="/admin/episodes" lookups={lk} createLabel="Add episode" modalWide urlKeys={["series_id"]} defaultSort={{ key: "id", dir: "desc" }}
      defaults={{ ...EP_DEFAULTS, series_id: Number(sp.get("series_id")) || null }} formTabs={VOD_TABS}
      header={(ctx) => <SeriesTools lookups={lk} reload={ctx.reload} />}
      filters={[{ key: "series_id", type: "lookup", endpoint: "/admin/series", label: "Todas as séries" },
        { key: "server", label: "Todos os servidores", options: (l) => [{ value: "none", label: "Sem servidor (fonte URL)" }, ...(l.servers || []).map((x) => ({ value: x.id, label: x.name }))] }, enabledFilter]}
      fields={episodeFields(null)} toBody={episodeBody}
      rowActions={(r) => <PreviewBtn kind="episode" r={r} />}
      columns={[
        { key: "id", label: "ID", sort: true, render: (r) => <span className="font-mono text-slate-500">{r.id}</span> },
        { key: "series_name", label: "Séries", render: (r) => <span className="font-medium" data-testid={`episode-series-${r.id}`}>{r.series_name}</span> },
        epCol, epTitleCol,
        { key: "server_names", label: "Servidores", render: (r) => <span className="text-[11px] font-mono text-slate-400" data-testid={`episode-servers-${r.id}`}>{(r.server_names || []).join(", ") || "—"}</span> },
        ...epTail,
      ]}
    />
  );
}

export function Series() {
  const [lk, reloadLk] = useLookups();
  const [ep, setEp] = useState(null);
  const [rk, setRk] = useState(0);
  const imp = useUrlAction("import");
  return (
    <>
      <ResourcePage testid="series-page" title="Séries" endpoint="/admin/series" lookups={lk} createLabel="Add series" modalWide reloadKey={`${ep ? 1 : 0}-${rk}`}
        bulkExtra={(sel, done) => <AddToBouquet kind="series" ids={sel} done={done} bouquets={lk.bouquets} />}
        defaults={{ enabled: true }}
        header={importHeader("series", lk, imp)}
        onSaved={async (saved, edit) => {
          await saveBouquets("series", saved, edit);
          // created from a provider: its episodes come along
          if (!edit?.id && saved?.id && edit?.form?.provider_ref) await api(`/admin/series/${saved.id}/provider_episodes`, { method: "POST", body: {} }).catch(() => {});
        }}
        filters={[catFilter("series"), enabledFilter]}
        formTabs={VOD_TABS.slice(0, 2)}
        fields={[
          { key: "tmdb", label: "Preencher do TMDB", type: "custom", full: true, render: (v, set) => <TmdbSearch type="tv" value={v} set={set} />, tab: "details" },
          { key: "provider", label: "Ou de um provedor", type: "custom", full: true, show: (v) => !v.id, render: (v, set, l) => <SeriesProvider v={v} set={set} lookups={l} />, tab: "details" },
          { key: "server_folder", label: "Ou de uma pasta do servidor", type: "custom", full: true, show: (v) => !v.id, tab: "details",
            render: (v, set, l) => <SeriesFolder v={v} lookups={l} onDone={() => setRk((x) => x + 1)} />,
            hint: "A pasta desta série, ou uma pasta geral: cada subpasta vira uma série se você incluir as subpastas." },
          { key: "name", label: "Título", required: true, tab: "details" },
          { key: "year", label: "Ano", type: "number", tab: "details" },
          langField,
          catsField("series", reloadLk),
          { key: "bouquet_ids", label: "Bouquets", type: "custom", full: true, render: (v, set, l) => <BouquetsPick res="series" id={v.id} value={v.bouquet_ids} set={(x) => set("bouquet_ids", x)} lookups={l} reload={reloadLk} />, tab: "details" },
          { key: "enabled", label: "Ativado", type: "toggle", toggleLabel: "Available to lines", tab: "details" },
          ...posterFields,
          ...infoFields(true),
        ]}
        toBody={({ category_name, episode_count, tmdb: _t, provider: _p, duration_min: _d, bouquet_ids: _b, ...f }) => infoBody(f)}
        columns={[
          { key: "id", label: "ID", sort: true, render: (r) => <span className="font-mono text-slate-500">{r.id}</span> },
          { key: "name", label: "Título", sort: true, render: (r) => (
            <div className="flex items-center gap-2">{r.poster ? <img src={imgSrc(r.poster)} alt="" className="w-6 h-9 object-cover rounded" /> : <div className="w-6 h-9 rounded bg-slate-800" />}<span className="font-medium">{r.name}</span></div>) },
          { key: "category_name", label: "Categoria", render: catLink },
          { key: "episode_count", label: "Episódios", render: (r) => <button type="button" onClick={(e) => { e.stopPropagation(); setEp(r); }} data-testid={`series-episode-count-${r.id}`} className="font-mono text-orange-300 hover:underline">{r.episode_count}</button> },
          { key: "year", label: "Ano", sort: true },
          { key: "enabled", label: "Estado", render: (r) => <Status value={r.enabled ? "enabled" : "disabled"} /> },
        ]}
        rowActions={(r) => <IconBtn icon={ListVideo} title="Episódios" data-testid={`series-episodes-${r.id}`} onClick={() => setEp(r)} />}
      />
      <Episodes series={ep} onClose={() => setEp(null)} />
    </>
  );
}

const KINDS = [{ value: "live", label: "Live" }, { value: "movie", label: "Filmes" }, { value: "series", label: "Séries" }];

const CAT_TABS = [["live", "TV ao vivo", Tv], ["movie", "Filmes", Film], ["series", "Séries", Clapperboard], ["radio", "Rádio", Radio]];

// like XUI: one tab per content type
export function Categories() {
  const [sp, setSp] = useSearchParams();
  const tabs = CAT_TABS.filter(([k]) => KINDS.some((o) => o.value === k));
  const tab = tabs.some(([k]) => k === sp.get("tab")) ? sp.get("tab") : "live";
  return (
    <div className="space-y-4 rise" data-testid="categories-page">
      <PageHead title="Categorias" sub="Categorias de TV ao vivo, filmes e séries, cada uma em sua aba" />
      <Card className="p-2"><Tabs testid="categories-tab" value={tab} onChange={(k) => setSp({ tab: k })} tabs={tabs} /></Card>
      <CategoryList key={tab} kind={tab} label={tabs.find(([k]) => k === tab)[1]} />
    </div>
  );
}

function CategoryList({ kind, label }) {
  const [lk] = useLookups();
  const [order, setOrder] = useState(false);
  const [rk, setRk] = useState(0);
  const ord = useUrlAction("order");
  useEffect(() => { if (ord) setOrder(true); }, [ord]);
  return (<>
    <ResourcePage compact testid={`categories-${kind}`} lookups={lk} title={`Categorias de ${label.toLowerCase()}` } endpoint="/admin/categories" baseQuery={{ kind }}
      createLabel="Adicionar categoria" defaults={{ kind, sort: 0 }} bulk={["delete"]} reloadKey={rk}
      beforeSave={({ _channel_order, ...b }) => b}
      onSaved={async (saved, edit) => {
        if (edit.id && edit.form._channel_order) await api(`/admin/categories/${edit.id}/channel_order`, { method: "POST", body: { ids: edit.form._channel_order } });
      }}
      header={() => <Button icon={ArrowUpDown} onClick={() => setOrder(true)} data-testid="category-reorder-btn">Ordem das categorias</Button>}
      fields={[
        { key: "name", label: "Nome", required: true },
        { key: "kind", label: "Tipo", type: "select", options: KINDS, placeholder: undefined, stringValue: true },
        { key: "sort", label: "Ordem", type: "number" },
        { key: "is_adult", label: "Conteúdo adulto", type: "toggle", toggleLabel: "Parental control", hint: "Como no XC VM: aparelhos MAG o travam atrás do PIN parental e os apps recebem is_adult = 1. Nomes com Adult, XXX, Porn ou 18+ são marcados quando a categoria é criada." },
        { key: "epg_source_id", label: "Guia de TV automático", type: "select", show: (v) => v.kind === "live", optionsFrom: (l) => (l.epg_sources || []).map((e) => ({ value: e.id, label: e.name })), placeholder: "Nenhum", hint: "Os canais desta categoria são vinculados a este guia automaticamente. Os incertos aparecem em Guia de TV > Para revisar." },
        { key: "_channel_order", label: "Ordem dos canais", type: "custom", full: true, show: (v) => v.kind === "live" && !!v.id, render: (v, set) => <CategoryChannels id={v.id} value={v._channel_order} onChange={(ids) => set("_channel_order", ids)} />, hint: "A ordem dos canais dentro desta categoria para seus clientes. A ordem das próprias categorias: Ordem das categorias, acima da lista." },
      ]}
      columns={[
        { key: "name", label: "Nome", sort: true, render: (r) => <span className="font-medium">{r.name}{r.is_adult && <span data-testid={`category-adult-${r.id}`} title="Conteúdo adulto: controle parental" className="ml-2 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300">18+</span>}</span> },
        { key: "kind", label: "Tipo", render: (r) => <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">{r.kind}</span> },
        { key: "items", label: "Items", render: (r) => <Go to={`/${r.kind === "live" ? "streams" : r.kind === "movie" ? "movies" : "series"}?category_id=${r.id}`} testid={`category-items-${r.id}`} className="font-mono text-orange-300">{r.items}</Go> },
        { key: "epg", label: "Guia", render: (r) => r.kind !== "live" ? null : r.epg_source_name ? <Go to={r.epg_review > 0 ? "/epg?tab=review" : "/epg?tab=auto"} testid={`category-epg-${r.id}`} className="text-[11px] text-slate-400">{r.epg_source_name}{r.epg_review > 0 && <span className="ml-1.5 text-amber-300">{r.epg_review} to review</span>}</Go> : <span className="text-[11px] text-slate-600">—</span> },
        { key: "sort", label: "Ordenar", sort: true, render: (r) => <span className="font-mono text-slate-500">{r.sort}</span> },
      ]}
    />
    <CategoryOrder kind={kind} label={label} open={order} onClose={() => setOrder(false)} onSaved={() => setRk((k) => k + 1)} />
  </>);
}
