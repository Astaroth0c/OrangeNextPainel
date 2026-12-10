import { useEffect, useRef, useState } from "react";
import { ArrowUp, CheckCircle2, CheckSquare, Download, FileVideo, Folder, FolderInput, FolderOpen, FolderPlus, Search, Server, Square, Subtitles, X } from "lucide-react";
import { api } from "../api";
import { Button, Input, Modal, Select, Toggle, cx, imgSrc, usePoll, useToast } from "../ui";
import { TMDB_LANGS } from "./Content";

const opts = (list) => (list || []).map((x) => ({ value: x.id, label: x.name }));
const isFile = (src) => /^(\/|file:\/\/)/.test((src || "").trim());
const size = (b) => (b > 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1048576))} MB`);
const Chip = ({ on, onClick, children, testid }) => (
  <button type="button" onClick={onClick} data-testid={testid}
    className={cx("px-2 py-0.5 rounded text-[11px] border transition-colors", on ? "bg-orange-600/25 border-orange-500/50 text-orange-200" : "border-white/10 text-slate-400 hover:text-slate-200")}>{children}</button>
);

/* ---- server file browser (XC VM file browser) ---------------------------------------------------------------- */

// mode: "video" (pick a video file), "sub" (a subtitle file), "folder" (pick the folder shown), "folders" (tick several
// folders, on any server: onPickMany gets [{server_id, path}])
// onFolder (video mode): also offer to add every video of the folder shown (folder import)
export function FileBrowser({ open, onClose, mode = "video", servers, server: s0, path: p0, onPick, onPickMany, onFolder, folderLabel }) {
  const toast = useToast();
  const [server, setServer] = useState("");
  const [path, setPath] = useState("/");
  const [typed, setTyped] = useState("/");
  const [ls, setLs] = useState(null);
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState([]);
  const many = mode === "folders";
  const isPicked = (p) => picked.some((x) => x.server_id === Number(server) && x.path === p);
  const toggle = (p) => setPicked((l) => (isPicked(p) ? l.filter((x) => !(x.server_id === Number(server) && x.path === p)) : [...l, { server_id: Number(server), path: p }]));
  const srvName = (id) => (servers || []).find((x) => x.id === id)?.name || `#${id}`;
  const go = async (srv, p) => {
    if (!srv) return;
    setBusy(true);
    try { const r = await api("/admin/vod_browse", { method: "POST", body: { server_id: Number(srv), path: p } }); setLs(r); setPath(r.path); setTyped(r.path); setQ(""); } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  useEffect(() => {
    if (!open) return;
    const srv = s0 || (servers || []).find((x) => x.role === "main")?.id || (servers || [])[0]?.id || "";
    const p = p0 ? (mode === "folder" ? p0 : p0.replace(/\/[^/]*$/, "") || "/") : "/";
    setServer(String(srv)); setLs(null); setPicked([]); go(srv, p);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const f = q.trim().toLowerCase();
  const dirs = (ls?.dirs || []).filter((d) => !f || d.name.toLowerCase().includes(f));
  const files = (ls?.files || []).filter((x) => (mode === "sub" ? x.kind === "sub" : x.kind === "video") && (!f || x.name.toLowerCase().includes(f)));
  return (
    <Modal open={open} onClose={onClose} top wide title={many ? "Choose folders on the servers" : mode === "folder" ? "Choose a folder on a server" : mode === "sub" ? "Choose a subtitle file" : "Choose a video file on a server"} testid="file-browser"
      footer={<><Button onClick={onClose} data-testid="file-browser-cancel">Cancelar</Button>
        {many && <Button variant="primary" icon={FolderPlus} disabled={!picked.length} onClick={() => { onPickMany(picked); onClose(); }} data-testid="file-browser-add-folders">{picked.length ? `Add ${picked.length} folder${picked.length > 1 ? "s" : ""}` : "Add folders"}</Button>}
        {mode === "video" && onFolder && <Button icon={FolderInput} disabled={!ls || ls.path === "/"} onClick={() => { onFolder({ server_id: Number(server), path }); onClose(); }} data-testid="file-browser-import-folder">{folderLabel}</Button>}
        {mode === "folder" && <Button variant="primary" disabled={!ls} onClick={() => { onPick({ server_id: Number(server), path }); onClose(); }} data-testid="file-browser-use-folder">Usar esta pasta</Button>}</>}>
      <div className="space-y-2">
        <div className="flex flex-wrap gap-2">
          <div className="w-44"><Select value={server} options={(servers || []).map((x) => ({ value: x.id, label: x.role === "main" ? `${x.name} (main)` : x.name }))} onChange={(e) => { setServer(e.target.value); go(e.target.value, "/"); }} data-testid="file-browser-server" /></div>
          <Input className="flex-1 min-w-[14rem]" value={typed} onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), go(server, typed))} data-testid="file-browser-path" />
          <Button loading={busy} onClick={() => go(server, typed)} data-testid="file-browser-go">Abrir</Button>
          {many && <Button icon={isPicked(path) ? CheckSquare : Square} disabled={!ls || path === "/"} onClick={() => toggle(path)} data-testid="file-browser-select-current">{isPicked(path) ? "Selected" : "Select this folder"}</Button>}
        </div>
        <div className="relative"><Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-500" />
          <Input className="pl-8" placeholder="Filtrar esta pasta" value={q} onChange={(e) => setQ(e.target.value)} data-testid="file-browser-filter" /></div>
        <div className="max-h-[50vh] overflow-y-auto rounded-md border border-white/10 divide-y divide-white/5 text-xs" data-testid="file-browser-list">
          {ls?.parent ? <button type="button" onClick={() => go(server, ls.parent)} className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-white/5" data-testid="file-browser-up"><ArrowUp className="w-3.5 h-3.5 text-slate-400" />..</button> : null}
          {dirs.map((d) => (
            <div key={d.path} className={cx("flex items-center", many && isPicked(d.path) && "bg-orange-600/15")}>
              {many && <button type="button" onClick={() => toggle(d.path)} title={isPicked(d.path) ? "Unselect" : "Select this folder"} aria-pressed={isPicked(d.path)}
                className="pl-3 pr-1 py-2 text-slate-400 hover:text-orange-300 transition-colors" data-testid={`file-browser-check-${d.name}`}>
                {isPicked(d.path) ? <CheckSquare className="w-4 h-4 text-orange-400" /> : <Square className="w-4 h-4" />}</button>}
              <button type="button" onClick={() => go(server, d.path)} className="flex-1 min-w-0 flex items-center gap-2 px-3 py-2 text-left hover:bg-white/5" data-testid={`file-browser-dir-${d.name}`}>
                <Folder className="w-3.5 h-3.5 text-amber-300" /><span className="truncate">{d.name}</span></button>
            </div>))}
          {many && files.map((x) => (
            <div key={x.path} className="flex items-center gap-2 px-3 py-1.5 pl-10 text-slate-500" data-testid={`file-browser-info-${x.name}`}>
              <FileVideo className="w-3.5 h-3.5 text-emerald-300/50" /><span className="truncate flex-1">{x.name}</span><span className="text-[10px] font-mono">{size(x.size)}</span></div>))}
          {mode !== "folder" && !many && files.map((x) => (
            <button type="button" key={x.path} onClick={() => { onPick({ server_id: Number(server), path: x.path }); onClose(); }} className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-white/5" data-testid={`file-browser-file-${x.name}`}>
              {x.kind === "sub" ? <Subtitles className="w-3.5 h-3.5 text-sky-300" /> : <FileVideo className="w-3.5 h-3.5 text-emerald-300" />}
              <span className="truncate flex-1">{x.name}</span>
              {x.exists && <span className="text-[10px] text-amber-300" data-testid={`file-browser-exists-${x.name}`}>already added</span>}
              <span className="text-[10px] font-mono text-slate-500">{size(x.size)}</span></button>))}
          {mode === "folder" && <div className="px-3 py-2 text-[11px] text-slate-500">{(ls?.files || []).filter((x) => x.kind === "video").length} video file(s) directly in this folder</div>}
          {ls && !dirs.length && (mode === "folder" || !files.length) && <div className="px-3 py-3 text-[11px] text-slate-500">{mode === "folder" || many ? "No sub folder" : "Nothing to pick here"}</div>}
        </div>
        {many && (
          <div className="rounded-md border border-white/10 p-2 space-y-1" data-testid="file-browser-picked">
            <div className="text-[10px] uppercase tracking-wider text-slate-500">{picked.length ? `${picked.length} folder(s) selected, played in this order` : "Tick the folders to play (sub folders included), on one or more servers"}</div>
            {picked.map((x, i) => (
              <div key={`${x.server_id}${x.path}`} className="flex items-center gap-2 text-[11px]" data-testid={`file-browser-picked-${i}`}>
                <span className="text-slate-500 w-5 text-right">{i + 1}.</span><Folder className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                <span className="font-mono truncate flex-1">{x.path}</span><span className="text-[10px] text-slate-500 shrink-0">{srvName(x.server_id)}</span>
                <button type="button" onClick={() => setPicked((l) => l.filter((_, j) => j !== i))} className="text-slate-500 hover:text-rose-300 transition-colors" title="Remover" data-testid={`file-browser-unpick-${i}`}><X className="w-3.5 h-3.5" /></button>
              </div>))}
          </div>)}
        {ls?.truncated && <p className="text-[11px] text-amber-300">Só as primeiras 5000 entradas aparecem: use o filtro.</p>}
      </div>
    </Modal>
  );
}

/* ---- pick from a provider ------------------------------------------------------------------------------------- */

// kind: movie | series; onPick gets the pick details (movie: link; series: info + episodes)
export function ProviderPick({ open, onClose, kind, providers, onPick, initial = "" }) {
  const toast = useToast();
  const [pid, setPid] = useState("0");
  const [q, setQ] = useState("");
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState("");
  useEffect(() => { if (open) { setQ(initial || ""); setRes(null); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const search = async () => {
    setBusy("search");
    try { setRes(await api("/admin/vod_provider/search", { method: "POST", body: { provider_id: Number(pid), kind, q } })); } catch (e) { toast(e.message, "err"); }
    setBusy("");
  };
  const pick = async (r) => {
    setBusy(`${r.provider_id}-${r.ref}`);
    try { onPick(await api("/admin/vod_provider/pick", { method: "POST", body: { provider_id: r.provider_id, ref: r.ref, kind } })); onClose(); } catch (e) { toast(e.message, "err"); }
    setBusy("");
  };
  return (
    <Modal open={open} onClose={onClose} top wide title={`Pick a ${kind === "series" ? "series" : "movie"} from a provider`} testid="provider-pick">
      <div className="space-y-2">
        {!(providers || []).length ? <p className="text-xs text-slate-400">Nenhum provedor ainda (página Provedores).</p> : <>
          <div className="flex flex-wrap gap-2">
            <div className="w-48"><Select value={pid} options={[{ value: "0", label: "Todos os provedores" }, ...opts(providers)]} onChange={(e) => setPid(e.target.value)} data-testid="provider-pick-provider" /></div>
            <Input className="flex-1 min-w-[14rem]" placeholder="Título a buscar" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), search())} data-testid="provider-pick-q" />
            <Button icon={Search} loading={busy === "search"} disabled={q.trim().length < 2} onClick={search} data-testid="provider-pick-search">Buscar</Button>
          </div>
          <p className="text-[11px] text-slate-500">A lista do provedor é lida uma vez e guardada por 10 minutos: a primeira busca pode levar alguns segundos.</p>
          {res && <div className="max-h-[50vh] overflow-y-auto rounded-md border border-white/10 divide-y divide-white/5" data-testid="provider-pick-results">
            {res.map((r) => (
              <button type="button" key={`${r.provider_id}-${r.ref}`} onClick={() => pick(r)} disabled={!!busy} data-testid={`provider-pick-result-${r.ref}`}
                className="w-full flex items-center gap-3 p-2 text-left hover:bg-white/5 disabled:opacity-60">
                {r.poster ? <img src={imgSrc(r.poster)} alt="" className="w-8 h-12 object-cover rounded" /> : <div className="w-8 h-12 rounded bg-slate-800" />}
                <div className="min-w-0 flex-1"><div className="text-xs truncate">{r.name} {r.year ? <span className="text-slate-500">({r.year})</span> : null}</div>
                  <div className="text-[10px] text-slate-500">{r.provider_name}{r.container ? ` · ${r.container}` : ""}</div></div>
                {busy === `${r.provider_id}-${r.ref}` && <span className="text-[10px] text-slate-400">Carregando…</span>}
              </button>))}
            {!res.length && <div className="p-3 text-[11px] text-slate-500">Nada encontrado</div>}
          </div>}
        </>}
      </div>
    </Modal>
  );
}

/* ---- source field: path / link + browse a server + pick from a provider ------------------------------------- */

export function SourceField({ v, set, lookups, kind = "movie", series, onFolderDone }) {
  const [browse, setBrowse] = useState(false);
  const [prov, setProv] = useState(false);
  const [eps, setEps] = useState(null);
  const [folder, setFolder] = useState(null);
  const fill = (k, val) => { if (val != null && val !== "" && !v[k]) set(k, val); };
  const useEpisode = (e) => { set("source", e.source); set("container", e.container || "auto"); set("server_id", null); set("season", e.season); set("episode", e.episode); fill("title", e.title); fill("plot", e.plot); fill("image", e.image); setEps(null); };
  return (
    <div className="space-y-1.5">
      <div className="flex gap-2">
        <Input className="flex-1" value={v.source || ""} onChange={(e) => set("source", e.target.value)} placeholder="https://cdn.example.com/movie.mp4  or  /home/vod/movie.mkv" data-testid="field-source" />
        <Button icon={FolderOpen} onClick={() => setBrowse(true)} data-testid="source-browse-btn" title="Navegar pelas pastas de um servidor">Servidor</Button>
        <Button icon={Download} onClick={() => setProv(true)} data-testid="source-provider-btn" title="Escolher de um provedor">Provedor</Button>
      </div>
      <p className="text-[11px] text-slate-500" data-testid="source-servers">Servers: {treeIds(v).map((id) => (lookups.servers || []).find((s) => s.id === id)?.name || `#${id}`).join(", ") || "main server"} (Servers tab)</p>
      <FileBrowser open={browse} onClose={() => setBrowse(false)} servers={lookups.servers} server={v.server_id} path={isFile(v.source) ? v.source : ""}
        onPick={({ server_id, path }) => { set("source", path); set("server_id", server_id); set("server_ids", [server_id]); set("container", "auto"); }}
        onFolder={kind === "movie" && !v.id ? setFolder : undefined} folderLabel="Add all the movies of this folder" />
      {kind === "movie" && <FolderImportModal open={!!folder} onClose={() => setFolder(null)} kind="movie" lookups={lookups} onDone={onFolderDone}
        preset={{ ...folder, category_id: v.category_id, bouquet_ids: v.bouquet_ids || [], language: v.tmdb_language || "" }} />}
      <ProviderPick open={prov} onClose={() => setProv(false)} kind={kind === "episode" ? "series" : "movie"} providers={lookups.providers} initial={kind === "episode" ? series?.name : v.name}
        onPick={(d) => {
          if (kind === "episode") { setEps(d); return; }
          set("source", d.source); set("container", d.container || "auto"); set("server_id", null); set("provider_id", d.provider_id); set("provider_ref", d.provider_ref);
          fill("name", d.name); fill("poster", d.poster); fill("year", d.year); fill("rating", d.rating); fill("tmdb_id", d.tmdb_id);
        }} />
      <Modal open={!!eps} onClose={() => setEps(null)} top wide title={`${eps?.name || ""}: choose the episode`} testid="provider-episodes">
        <div className="max-h-[55vh] overflow-y-auto rounded-md border border-white/10 divide-y divide-white/5">
          {(eps?.episodes || []).map((e) => (
            <button type="button" key={e.source} onClick={() => useEpisode(e)} data-testid={`provider-episode-${e.season}-${e.episode}`} className="w-full flex items-center gap-3 p-2 text-left text-xs hover:bg-white/5">
              <span className="font-mono text-orange-300 w-16">S{String(e.season).padStart(2, "0")}E{String(e.episode).padStart(2, "0")}</span><span className="truncate">{e.title}</span></button>))}
          {eps && !eps.episodes?.length && <div className="p-3 text-[11px] text-slate-500">Esta série não tem episódios no provedor</div>}
        </div>
      </Modal>
    </div>
  );
}

export function SubBrowse({ servers, server, onPick }) {
  const [open, setOpen] = useState(false);
  return (<>
    <Button icon={FolderOpen} className="h-7" onClick={() => setOpen(true)} data-testid="subtitle-browse-btn">Arquivo de legenda num servidor</Button>
    <FileBrowser open={open} onClose={() => setOpen(false)} mode="sub" servers={servers} server={server} onPick={({ path }) => onPick(path)} />
  </>);
}

/* ---- categories in a single field (first = main category), type to create --------------------------------- */

export function CategoriesPick({ kind, v, set, lookups, reload }) {
  const toast = useToast();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [added, setAdded] = useState([]);
  const all = [...(lookups.categories || []).filter((c) => c.kind === kind), ...added.filter((a) => !(lookups.categories || []).some((c) => c.id === a.id))];
  const cur = [v.category_id, ...(v.category_ids || [])].filter((x, i, a) => x != null && a.indexOf(x) === i);
  const put = (ids) => { set("category_id", ids[0] ?? null); set("category_ids", ids.slice(1)); setOpen(false); };
  const f = q.trim().toLowerCase();
  const sugg = all.filter((c) => !cur.includes(c.id) && (!f || c.name.toLowerCase().includes(f))).slice(0, 50);
  const exact = all.some((c) => c.name.toLowerCase() === f);
  const create = async () => {
    try { const c = await api("/admin/categories", { method: "POST", body: { kind, name: q.trim() } }); setAdded((a) => [...a, c]); put([...cur, c.id]); setQ(""); reload?.(); } catch (e) { toast(e.message, "err"); }
  };
  const name = (id) => all.find((c) => c.id === id)?.name || `#${id}`;
  return (
    <div className="space-y-1.5" data-testid="field-categories">
      <div className="relative">
        <Input value={q} placeholder="Digite para adicionar uma categoria, ou um nome novo para criá-la" onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 200)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (sugg.length && f) { put([...cur, sugg[0].id]); setQ(""); } else if (f && !exact) create(); } }} data-testid="field-categories-input" />
        {open && (sugg.length > 0 || (f && !exact)) && (
          <div className="absolute z-40 mt-1 w-full max-h-56 overflow-y-auto rounded-lg border border-white/10 bg-slate-900 shadow-xl" data-testid="field-categories-menu">
            {sugg.map((c) => <button type="button" key={c.id} onMouseDown={(e) => e.preventDefault()} onClick={() => { put([...cur, c.id]); setQ(""); }} data-testid={`field-categories-opt-${c.id}`} className="w-full px-3 py-1.5 text-left text-xs hover:bg-white/5">{c.name}</button>)}
            {f && !exact && <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={create} data-testid="field-categories-create" className="w-full px-3 py-1.5 text-left text-xs text-orange-300 hover:bg-white/5">Create “{q.trim()}”</button>}
          </div>)}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {cur.map((id, i) => (
          <span key={id} className={cx("inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] border", i === 0 ? "bg-orange-600/25 border-orange-500/50 text-orange-100" : "border-white/15 text-slate-300")} data-testid={`field-categories-chip-${id}`}>
            {name(id)}{i === 0 && cur.length > 1 && <span className="text-[9px] uppercase text-orange-300">main</span>}
            {i > 0 && <button type="button" className="text-[9px] uppercase text-slate-400 hover:text-orange-200" onClick={() => put([id, ...cur.filter((x) => x !== id)])} data-testid={`field-categories-main-${id}`}>make main</button>}
            <button type="button" onClick={() => put(cur.filter((x) => x !== id))} data-testid={`field-categories-remove-${id}`}><X className="w-3 h-3" /></button>
          </span>))}
        {!cur.length && <span className="text-[11px] text-slate-500">Sem categoria</span>}
      </div>
    </div>
  );
}

/* ---- servers: file = the server holding it; link = the servers that deliver it (least loaded) ------------- */

export function ServerChips({ servers, value, onChange, testid = "field-server_ids" }) {
  const cur = value || [];
  return (
    <div className="flex flex-wrap gap-1.5" data-testid={testid}>
      {(servers || []).map((s) => { const on = cur.includes(s.id); return <Chip key={s.id} on={on} testid={`${testid}-opt-${s.id}`} onClick={() => onChange(on ? cur.filter((x) => x !== s.id) : [...cur, s.id])}>{s.role === "main" ? `${s.name} (main)` : s.name}</Chip>; })}
    </div>
  );
}

// ticked servers of a title (an older file only has the server holding it)
export const treeIds = (v) => ((v.server_ids || []).length ? v.server_ids : v.server_id ? [v.server_id] : []);

// XC VM server tree: the main server, its load balancers under it; tick the servers of this title
export function VodServerTree({ servers, value, onChange, testid = "server-tree" }) {
  const all = servers || [];
  const roots = all.filter((s) => s.role === "main");
  const kids = all.filter((s) => s.role !== "main");
  const cur = value || [];
  const row = (s, child) => (
    <label key={s.id} className={cx("flex items-center gap-2 px-2 py-1.5 rounded text-xs cursor-pointer hover:bg-white/5", cur.includes(s.id) && "text-orange-100")} data-testid={`${testid}-${s.id}`}>
      <input type="checkbox" className="accent-orange-500" checked={cur.includes(s.id)} onChange={() => onChange(cur.includes(s.id) ? cur.filter((x) => x !== s.id) : [...cur, s.id])} data-testid={`${testid}-check-${s.id}`} />
      {child && <span className="text-slate-600 -ml-1">└</span>}
      <Server className={cx("w-3.5 h-3.5", s.enabled === false ? "text-slate-600" : "text-slate-400")} />
      <span>{s.name}</span>{s.role === "main" && <span className="text-[10px] text-slate-500">main server</span>}
      {s.enabled === false && <span className="text-[10px] text-amber-300">disabled</span>}
    </label>
  );
  return (
    <div className="rounded-md border border-white/10 p-1.5" data-testid={testid}>
      {roots.map((s) => row(s, false))}
      <div className={cx(roots.length && "ml-4 pl-2 border-l border-white/10")}>{kids.map((s) => row(s, true))}</div>
    </div>
  );
}

export function VodServers({ v, set, lookups }) {
  const ids = treeIds(v);
  const file = isFile(v.source);
  const put = (x) => { set("server_ids", x); if (file) set("server_id", x.includes(v.server_id) ? v.server_id : x[0] ?? null); };
  return (
    <div className="space-y-1.5">
      <VodServerTree servers={lookups.servers} value={ids} onChange={put} />
      <p className="text-[11px] text-slate-500" data-testid="server-tree-help">
        {file ? (ids.length > 1 ? "The file must be at this same path on every ticked server; each viewer goes to the least loaded one." : ids.length ? "The file is on this server." : "None ticked: the file is on the main server.")
          : ids.length ? "Each viewer is sent to the least loaded of the ticked servers (like live channels)." : "None ticked: the main server delivers it."}
        {v.direct_source ? " Direct source is on: apps go straight to the link." : ""}</p>
    </div>
  );
}

/* ---- import a whole folder (XC VM "Import" in Add movie / Add series) ---------------------------------------- */

export function FolderImport({ kind, lookups, onDone, trigger }) {
  const [open, setOpen] = useState(false);
  useEffect(() => { if (trigger) setOpen(true); }, [trigger]);
  return (<>
    <Button icon={FolderInput} onClick={() => setOpen(true)} data-testid="folder-import-btn">Importar uma pasta</Button>
    <FolderImportModal open={open} onClose={() => setOpen(false)} kind={kind} lookups={lookups} onDone={onDone} />
  </>);
}

// Add series: a general folder of a server (each sub folder a series) or the folder of this series
export function SeriesFolder({ v, lookups, onDone }) {
  const [browse, setBrowse] = useState(false);
  const [folder, setFolder] = useState(null);
  return (<>
    <Button icon={FolderOpen} onClick={() => setBrowse(true)} data-testid="series-folder-btn">Pasta do servidor</Button>
    <FileBrowser open={browse} onClose={() => setBrowse(false)} mode="folder" servers={lookups.servers} onPick={setFolder} />
    <FolderImportModal open={!!folder} onClose={() => setFolder(null)} kind="series" lookups={lookups} onDone={onDone}
      preset={{ ...folder, category_id: v.category_id, bouquet_ids: v.bouquet_ids || [], language: v.tmdb_language || "" }} />
  </>);
}

const FRESH = { server_id: null, path: "", recursive: false, category_id: null, bouquet_ids: [], disable_tmdb: false, skip_no_match: true, language: "" };

function FolderPreview({ p, kind, recursive }) {
  if (!p) return <p className="text-[11px] text-slate-500" data-testid="folder-import-preview">Contando os arquivos…</p>;
  const what = kind === "series" ? "episode file(s)" : "movie(s)";
  const known = p.direct_exists + (recursive ? p.sub_exists : 0);
  return (
    <p className="text-[11px] text-slate-300" data-testid="folder-import-preview">
      <span data-testid="folder-import-direct">{p.direct} {what} directly in this folder</span>
      {" · "}<span data-testid="folder-import-sub" className={recursive ? "text-emerald-300" : "text-slate-500"}>{p.sub} more in {p.sub_folders} sub folder(s){recursive ? "" : " (not included)"}</span>
      {known ? <span className="text-amber-300"> · {known} already in the panel (skipped)</span> : null}
    </p>
  );
}

// preset: server_id / path / category / bouquets / language of the form it is opened from
export function FolderImportModal({ open, onClose, kind, lookups, onDone, preset }) {
  const toast = useToast();
  const [browse, setBrowse] = useState(false);
  const [o, setO] = useState(FRESH);
  const [prev, setPrev] = useState(null);
  const [job, setJob] = useState(null);
  const [busy, setBusy] = useState(false);
  const done = useRef(false);
  useEffect(() => { if (open) { setO({ ...FRESH, ...(preset || {}), category_id: preset?.category_id ?? null, bouquet_ids: preset?.bouquet_ids || [] }); setJob(null); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setPrev(null);
    if (!open || !o.server_id || !o.path) return;
    api("/admin/vod_folder_preview", { method: "POST", body: { server_id: o.server_id, path: o.path } }).then(setPrev).catch((e) => toast(e.message, "err"));
  }, [open, o.server_id, o.path]); // eslint-disable-line react-hooks/exhaustive-deps
  const fresh = prev ? prev.direct - prev.direct_exists + (o.recursive ? prev.sub - prev.sub_exists : 0) : null;
  const start = async () => {
    setBusy(true);
    try { const r = await api("/admin/vod_folder_import", { method: "POST", body: { ...o, kind } }); done.current = false; setJob({ id: r.id }); } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  usePoll(() => {
    if (!job?.id || done.current) return undefined;
    return api(`/admin/watch_folders/${job.id}`).then((f) => {
      setJob({ id: job.id, f });
      if (!f.enabled && f.last_scan) { done.current = true; onDone?.(); }
    }).catch(() => {});
  }, 2000, [job?.id]);
  const f = job?.f;
  const finished = f && !f.enabled && f.last_scan;
  return (
    <>
      <Modal open={open} onClose={onClose} top wide title={`Import ${kind === "series" ? "series" : "movies"} from a server folder`} testid="folder-import-modal"
        footer={<><Button onClick={onClose} data-testid="folder-import-close">Fechar</Button>
          {!job && <Button variant="primary" loading={busy} disabled={!o.server_id || !o.path || !o.category_id || fresh === 0} onClick={start} data-testid="folder-import-run">Importar</Button>}</>}>
        {!job ? <div className="space-y-3">
          <div className="flex gap-2">
            <Input className="flex-1" readOnly value={o.path ? `${(lookups.servers || []).find((s) => s.id === o.server_id)?.name || ""}: ${o.path}` : ""} placeholder="Nenhuma pasta escolhida" data-testid="folder-import-path" />
            <Button icon={FolderOpen} onClick={() => setBrowse(true)} data-testid="folder-import-browse">Escolher a pasta</Button>
          </div>
          <Toggle checked={o.recursive} onChange={(x) => setO({ ...o, recursive: x })} testid="folder-import-recursive"
            label={kind === "series" ? "Also add the sub folders (seasons, and one series per sub folder)" : "Also add the movies in the sub folders"} />
          {o.server_id && o.path ? <FolderPreview p={prev} kind={kind} recursive={o.recursive} /> : null}
          {fresh === 0 && <p className="text-[11px] text-amber-300" data-testid="folder-import-nothing">{prev.sub && !o.recursive ? "Nothing new directly in this folder: turn on the sub folders option." : "Nothing new to add from this folder."}</p>}
          <div className="grid sm:grid-cols-2 gap-3">
            <div className="space-y-1"><div className="text-[11px] text-slate-400">Categoria</div>
              <Select value={o.category_id ?? ""} placeholder="Escolher a categoria" options={opts((lookups.categories || []).filter((c) => c.kind === kind))} onChange={(e) => setO({ ...o, category_id: e.target.value ? Number(e.target.value) : null })} data-testid="folder-import-category" /></div>
            <div className="space-y-1"><div className="text-[11px] text-slate-400">Idioma do TMDB</div>
              <Select value={o.language} placeholder="Configuração do painel" options={TMDB_LANGS} onChange={(e) => setO({ ...o, language: e.target.value })} data-testid="folder-import-language" /></div>
          </div>
          <div className="space-y-1"><div className="text-[11px] text-slate-400">Bouquets</div>
            <div className="flex flex-wrap gap-1.5">{(lookups.bouquets || []).map((b) => { const on = o.bouquet_ids.includes(b.id); return <Chip key={b.id} on={on} testid={`folder-import-bouquet-${b.id}`} onClick={() => setO({ ...o, bouquet_ids: on ? o.bouquet_ids.filter((x) => x !== b.id) : [...o.bouquet_ids, b.id] })}>{b.name}</Chip>; })}</div></div>
          <Toggle checked={o.disable_tmdb} onChange={(x) => setO({ ...o, disable_tmdb: x })} label="Não usar TMDB (títulos dos nomes dos arquivos)" testid="folder-import-no-tmdb" />
          {!o.disable_tmdb && <Toggle checked={o.skip_no_match} onChange={(x) => setO({ ...o, skip_no_match: x })} label="Pular os arquivos não encontrados no TMDB (desligado: adicionados com o nome do arquivo)" testid="folder-import-skip" />}
          <p className="text-[11px] text-slate-500">Arquivos já no painel são ignorados. IDs TMDB / TVDB nos nomes ([tmdbid-603]) são usados como nas pastas monitoradas.</p>
        </div> : <div className="space-y-2 text-xs" data-testid="folder-import-status">
          <p className={finished ? "text-emerald-300 font-semibold" : "text-slate-300"}>{finished ? <><CheckCircle2 className="w-4 h-4 inline -mt-0.5" /> Importação concluída</> : "Importing…"}</p>
          {f && <p data-testid="folder-import-count">{f.item_count} {kind === "series" ? "episode(s)" : "movie(s)"} added{f.problem_count ? ` · ${f.problem_count} file(s) not imported (Watch folders > Results)` : ""}</p>}
          {f?.last_status && <p className="text-slate-400 font-mono text-[11px]" data-testid="folder-import-last">{f.last_status}</p>}
        </div>}
        <FileBrowser open={browse} onClose={() => setBrowse(false)} mode="folder" servers={lookups.servers} server={o.server_id} path={o.path} onPick={({ server_id, path }) => setO({ ...o, server_id, path })} />
      </Modal>
    </>
  );
}

/* ---- Add episode: this episode's info from TMDB ------------------------------------------------------------- */

export function EpisodeTmdb({ v, set, series }) {
  const toast = useToast();
  const [list, setList] = useState(null);
  const [busy, setBusy] = useState(false);
  if (!series?.tmdb_id) return <p className="text-[11px] text-slate-500" data-testid="episode-tmdb-none">Vincule a série ao TMDB antes (Editar a série &gt; Preencher do TMDB).</p>;
  const load = async () => {
    setBusy(true);
    try { setList(await api("/admin/tmdb/season", { query: { id: series.tmdb_id, season: v.season || 1, lang: series.tmdb_language || "" } })); } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  const pick = (e) => {
    set("episode", e.episode);
    ["title", "plot", "image", "release_date", "rating", "duration_min"].forEach((k) => e[k] != null && e[k] !== "" && set(k, e[k]));
    setList(null); toast(`Filled from TMDB: ${e.title}`);
  };
  return (
    <div className="space-y-2" data-testid="episode-tmdb">
      <Button icon={Search} loading={busy} onClick={load} data-testid="episode-tmdb-btn">TMDB episodes of season {v.season || 1}</Button>
      {list && <div className="max-h-64 overflow-y-auto rounded-md border border-white/10 divide-y divide-white/5" data-testid="episode-tmdb-results">
        {list.map((e) => (
          <button type="button" key={e.episode} onClick={() => pick(e)} data-testid={`episode-tmdb-pick-${e.episode}`} className={cx("w-full flex items-center gap-3 p-2 text-left hover:bg-white/5", Number(v.episode) === e.episode && "bg-orange-600/10")}>
            {e.image ? <img src={e.image} alt="" className="w-16 h-9 object-cover rounded" /> : <div className="w-16 h-9 rounded bg-slate-800" />}
            <div className="min-w-0"><div className="text-xs truncate"><span className="font-mono text-orange-300 mr-1.5">E{String(e.episode).padStart(2, "0")}</span>{e.title}</div>
              <div className="text-[10px] text-slate-500 line-clamp-1">{e.release_date}{e.plot ? ` · ${e.plot}` : ""}</div></div>
          </button>))}
      </div>}
    </div>
  );
}
