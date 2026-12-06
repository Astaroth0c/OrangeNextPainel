import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, AudioLines, ChevronDown, ChevronRight, FolderOpen, FolderTree, Gauge, KeyRound, Plus, Radio, Server, Trash2, Video } from "lucide-react";
import { FileBrowser } from "./VodPickers";
import { api, fmt } from "../api";
import { Button, IconBtn, Input, Modal, Select, Status, useToast } from "../ui";

/* stream technical information (native engine probe, no ffprobe) */
export const infoLine = (i) => !i ? "" : [
  i.video, i.width ? `${i.width}×${i.height}` : "", i.fps ? `${Math.round(i.fps * 100) / 100} fps` : "",
  ...(i.audio || []).map((a) => [a.codec, a.channels ? `${a.channels}ch` : "", a.rate ? `${a.rate / 1000} kHz` : "", a.lang].filter(Boolean).join(" ")),
  i.subtitles ? `${i.subtitles} subtitle track(s)` : "",
].filter(Boolean).join(" · ");

/* why a channel is down when the provider clearly refuses it (engine fail_kind) */
const httpCode = (e) => (/HTTP (\d{3})/.exec(e || "") || [])[1];
export function refusedReason(st) {
  if (!st || st.status === "online") return "";
  const c = httpCode(st.error);
  switch (st.fail_kind) {
    case "refused": return `Refused by the provider (HTTP ${c || "401/403"}): the token in the source address has probably expired`;
    case "gone": return `Not found at the provider (HTTP ${c || "404"}): the link expired or was removed`;
    case "no_key": return "No ClearKey for this content: its KID is not in the channel keys";
    case "unreachable": return "Provider address unreachable (connection refused or unknown domain)";
    default: return "";
  }
}
export const sinceText = (t) => t ? `since ${fmt.dateTime(t * 1000)} (${fmt.dur(Date.now() / 1000 - t)})` : "";
const KEY_STATE = { ok: ["key saved", "text-emerald-300"], any: ["key without KID used", "text-slate-300"], other: ["not in the keys: the only saved key is tried, the picture may stay black", "text-amber-300"], missing: ["no key: this track cannot play", "text-rose-300"] };

/* ClearKey KIDs of the content and whether each one has a key (KIDs are public, keys are never shown) */
export function DrmKids({ drm, testid }) {
  if (!drm?.kids?.length) return null;
  return (
    <div className="space-y-0.5" data-testid={testid}>
      {drm.kids.map((k) => {
        const [txt, tone] = KEY_STATE[k.key] || KEY_STATE.missing;
        return (
          <div key={k.kid} className="flex flex-wrap gap-x-2 text-[11px]" data-testid={`${testid}-${k.kid}`}>
            <span className="text-slate-400 w-24 shrink-0">{k.track}</span>
            <span className="font-mono text-slate-500 break-all">{k.kid}</span>
            <span className={tone}>{txt}</span>
          </div>
        );
      })}
    </div>
  );
}

/* warning block: missing ClearKey for a KID, or a clear refusal of the provider */
export function DrmWarning({ st, testid, inForm }) {
  const why = refusedReason(st);
  const missing = st?.drm?.missing > 0;
  if (!why && !missing) return null;
  return (
    <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100 space-y-1.5" data-testid={testid}>
      {why && <div className="flex items-start gap-2" data-testid={`${testid}-reason`}><AlertTriangle className="w-4 h-4 shrink-0 text-amber-300 mt-px" /><span>{why} <span className="text-amber-200/70">{sinceText(st.failing_since)}</span></span></div>}
      {missing && (
        <div data-testid={`${testid}-missing`}>
          <div className="flex items-center gap-2 mb-1"><KeyRound className="w-4 h-4 shrink-0 text-amber-300" />{st.drm.missing === 1 ? "1 track of this channel has no matching ClearKey." : `${st.drm.missing} tracks of this channel have no matching ClearKey.`} {inForm ? "Add the missing KID:KEY below, one per line." : "Add the missing KID:KEY in Edit > Advanced > ClearKey keys."}</div>
          {!inForm && <DrmKids drm={{ kids: st.drm.kids.filter((k) => k.key === "missing" || k.key === "other") }} testid={`${testid}-kids`} />}
        </div>
      )}
    </div>
  );
}

const Row = ({ k, children, testid }) => (
  <div className="flex gap-3 py-1.5 border-b border-white/5 text-xs"><span className="w-28 shrink-0 text-slate-500">{k}</span><span className="font-mono text-slate-200" data-testid={testid}>{children}</span></div>
);

export function ProbeResult({ res }) {
  if (!res) return null;
  if (!res.ok) return (
    <div className="space-y-2">
      <div className="text-xs text-rose-300" data-testid="probe-error">{res.sources > 1 ? `None of the ${res.sources} sources answered` : "The source did not answer"}: {res.error}</div>
      {res.drm?.kids?.length ? <DrmKids drm={res.drm} testid="probe-drm-kids" /> : null}
    </div>
  );
  const i = res.info || {};
  return (
    <div data-testid="probe-result">
      {res.sources > 1 && <Row k="Answering source" testid="probe-source">{res.source} of {res.sources}</Row>}
      <Row k="Source type" testid="probe-kind">{res.kind || "—"}</Row>
      <Row k="First data" testid="probe-ttfb">{res.ttfb_ms != null ? `${res.ttfb_ms} ms` : "—"}</Row>
      <Row k="Bitrate" testid="probe-bitrate">{res.bitrate_kbps ? `${res.bitrate_kbps} kb/s` : "—"}</Row>
      <Row k="Video" testid="probe-video">{i.video ? `${i.video}${i.width ? ` · ${i.width}×${i.height}` : ""}${i.fps ? ` · ${Math.round(i.fps * 100) / 100} fps` : ""}` : "none"}</Row>
      {(i.audio || []).length ? i.audio.map((a, n) => (
        <Row key={n} k={`Audio ${n + 1}`} testid={`probe-audio-${n}`}>{[a.codec, a.channels ? `${a.channels} channels` : "", a.rate ? `${a.rate} Hz` : "", a.lang].filter(Boolean).join(" · ")}</Row>
      )) : <Row k="Audio" testid="probe-audio-none">none</Row>}
      <Row k="Subtitles" testid="probe-subs">{i.subtitles || 0}</Row>
      {res.drm && <Row k="ClearKey" testid="probe-drm">{res.drm.keys} key(s){res.drm.missing ? <span className="text-rose-300"> · {res.drm.missing} track(s) without key</span> : res.drm.kids?.length ? <span className="text-emerald-300"> · every track has its key</span> : null}</Row>}
      {res.drm?.kids?.length ? <div className="py-1.5 border-b border-white/5"><DrmKids drm={res.drm} testid="probe-drm-kids" /></div> : null}
    </div>
  );
}

export function ProbeModal({ open, body, title, onClose }) {
  const toast = useToast();
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true); setRes(null);
    try { setRes(await api("/admin/probe", { method: "POST", body })); } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  useEffect(() => { if (open) run(); else setRes(null); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Modal open={open} onClose={onClose} title={title || "Stream information"} testid="probe-modal"
      footer={<Button icon={Gauge} loading={busy} onClick={run} data-testid="probe-run-btn">Test again</Button>}>
      {busy && <div className="text-xs text-slate-400" data-testid="probe-busy">Reading the source for a few seconds…</div>}
      <ProbeResult res={res} />
    </Modal>
  );
}

/* "Test the sources" inside the channel form: every source typed, each on its own (saved ClearKey keys stay on the server) */
export function ProbeField({ v }) {
  const [open, setOpen] = useState(false);
  const srcs = (v.sources || []).map((s) => s.trim()).filter(Boolean);
  const base = { stream_id: v.id || 0, proxy_id: v.proxy_id ?? null, user_agent: v.user_agent || "", headers: v.headers || "", drm_keys: v.drm_keys || "", server_id: (v.server_ids || [])[0] || 1 };
  return (
    <>
      <Button icon={Gauge} disabled={!srcs.length} onClick={() => setOpen(true)} data-testid="stream-probe-form-btn">{srcs.length > 1 ? `Test the ${srcs.length} sources` : "Test the source"}</Button>
      {srcs.length > 1
        ? <ProbeAllModal open={open} sources={srcs} base={base} onClose={() => setOpen(false)} />
        : <ProbeModal open={open} body={{ ...base, source: srcs[0] }} title="Source test" onClose={() => setOpen(false)} />}
    </>
  );
}

// host … /last part of the path: enough to tell the sources apart without the whole address
const srcLabel = (s) => {
  try { const u = new URL(s); return `${u.host} … /${u.pathname.split("/").filter(Boolean).pop() || ""}`; } catch { return s.length > 60 ? `${s.slice(0, 60)}…` : s; }
};
const probeSummary = (r) => {
  const i = r.info || {};
  return [r.kind, i.video && `${i.video}${i.width ? ` ${i.width}×${i.height}` : ""}${i.fps ? ` ${Math.round(i.fps * 100) / 100} fps` : ""}`,
    ...(i.audio || []).map((a) => [a.codec, a.lang].filter(Boolean).join(" ")), r.bitrate_kbps ? `${r.bitrate_kbps} kb/s` : "",
    r.ttfb_ms != null ? `first data ${r.ttfb_ms} ms` : ""].filter(Boolean).join(" · ");
};

/* every source of the channel tested on its own, 3 at a time: which ones work, and what each one carries */
function ProbeAllModal({ open, sources, base, onClose }) {
  const [res, setRes] = useState([]);
  const [shown, setShown] = useState(null);
  const [run, setRun] = useState(0);
  useEffect(() => {
    if (!open) { setRes([]); setShown(null); return undefined; }
    let live = true;
    let next = 0;
    setRes(sources.map(() => ({ busy: true })));
    const worker = async () => {
      while (live && next < sources.length) {
        const i = next++;
        let r;
        try { r = await api("/admin/probe", { method: "POST", body: { ...base, source: sources[i] } }); } catch (e) { r = { ok: false, error: e.message }; }
        if (live) setRes((x) => x.map((y, j) => (j === i ? r : y)));
      }
    };
    [0, 1, 2].forEach(() => worker());
    return () => { live = false; };
  }, [open, run]); // eslint-disable-line react-hooks/exhaustive-deps
  const busy = res.some((r) => r.busy);
  const ok = res.filter((r) => r.ok).length;
  return (
    <Modal open={open} onClose={onClose} title={`Source test · ${sources.length} sources`} testid="probe-all-modal"
      footer={<Button icon={Gauge} loading={busy} onClick={() => setRun(run + 1)} data-testid="probe-all-run-btn">Test again</Button>}>
      <div className="space-y-2">
        <div className="text-xs text-slate-400" data-testid="probe-all-summary">
          {busy ? "Reading each source for a few seconds…" : `${ok} of ${sources.length} sources work${ok < sources.length ? ": the engine skips the others and goes on with the next one" : ""}`}
        </div>
        {sources.map((s, i) => {
          const r = res[i] || { busy: true };
          return (
            <div key={i} className="rounded-md border border-white/10" data-testid={`probe-src-${i}`}>
              <button type="button" disabled={r.busy} onClick={() => setShown(shown === i ? null : i)} data-testid={`probe-src-toggle-${i}`}
                className="w-full flex items-center gap-2 px-3 py-2 text-left hover:bg-white/5 transition-colors disabled:cursor-default">
                <span className="w-6 shrink-0 font-mono text-[11px] text-slate-500">#{i + 1}</span>
                <span className="flex-1 min-w-0">
                  <span className="block truncate font-mono text-xs text-slate-200" title={s}>{srcLabel(s)}</span>
                  <span className={`block truncate text-[11px] ${r.busy || r.ok ? "text-slate-400" : "text-rose-300"}`} data-testid={`probe-src-summary-${i}`}>
                    {r.busy ? "Reading…" : r.ok ? probeSummary(r) : r.error || "No answer"}</span>
                </span>
                <Status value={r.busy ? "connecting" : r.ok ? "online" : "down"} label={r.busy ? "testing" : r.ok ? "works" : "fails"} testid={`probe-src-status-${i}`} />
                {!r.busy && (shown === i ? <ChevronDown className="w-3.5 h-3.5 text-slate-500" /> : <ChevronRight className="w-3.5 h-3.5 text-slate-500" />)}
              </button>
              {shown === i && !r.busy && <div className="px-3 pb-3" data-testid={`probe-src-details-${i}`}><ProbeResult res={r} /></div>}
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

/* created channel: movies, whole series, files or folders played one after another in a loop */
const ITEM_TYPES = [{ value: "movie", label: "Movie" }, { value: "series", label: "Series (every episode)" }, { value: "file", label: "File on the server" },
  { value: "folder", label: "Folders on the server" }];

// a folder item: how many videos it plays on its server right now and in which order (read again by the engine at every loop)
function FolderInfo({ it, i, server }) {
  const [r, setR] = useState(null);
  const [open, setOpen] = useState(false);
  const srv = it.server_id || server;
  useEffect(() => {
    if (!srv) return;
    setR(null);
    api("/admin/playlist_folder", { method: "POST", body: { server_id: srv, path: it.path } }).then(setR).catch((e) => setR({ error: e.message }));
  }, [srv, it.path]);
  const name = (p) => p.slice(it.path.replace(/\/$/, "").length + 1);
  return (
    <>
      <button type="button" onClick={() => setOpen(!open)} disabled={!r?.total} data-testid={`playlist-folder-count-${i}`}
        className={`shrink-0 flex items-center gap-0.5 text-[10px] transition-colors ${r?.error ? "text-amber-300" : "text-slate-400 hover:text-slate-200"}`}>
        {r?.total ? (open ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />) : null}
        {!r ? "…" : r.error ? r.error : `${r.total} video${r.total === 1 ? "" : "s"}`}
      </button>
      {open && r?.files && (
        <ol className="order-last basis-full ml-16 mt-1 max-h-40 overflow-y-auto text-[10px] font-mono text-slate-400 list-decimal list-inside" data-testid={`playlist-folder-files-${i}`}>
          {r.files.map((f) => <li key={f} className="truncate">{name(f)}</li>)}
          {r.total > r.files.length && <li className="list-none text-slate-500">… and {r.total - r.files.length} more</li>}
        </ol>
      )}
    </>
  );
}

export function PlaylistField({ value = [], onChange }) {
  const [type, setType] = useState("movie");
  const [q, setQ] = useState("");
  const [lists, setLists] = useState({});
  useEffect(() => {
    if (type !== "file" && !lists[type]) api(`/admin/content/${type}`).then((d) => setLists((x) => ({ ...x, [type]: d }))).catch(() => {});
  }, [type, lists]);
  const found = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? (lists[type] || []).filter((i) => i.name.toLowerCase().includes(s)).slice(0, 30) : [];
  }, [q, type, lists]);
  const add = (it) => { onChange([...value, it]); setQ(""); };
  const toast = useToast();
  const [browse, setBrowse] = useState(false);
  const [servers, setServers] = useState([]);
  const onServer = type === "file" || type === "folder";
  useEffect(() => { api("/admin/servers").then((s) => setServers(s.filter((x) => x.role !== "proxy"))).catch(() => {}); }, []);
  const mainId = servers.find((x) => x.role === "main")?.id || servers[0]?.id || 1;
  const addItem = () => { const p = q.trim(); if (p) add(type === "folder" ? { type: "folder", path: p, server_id: mainId } : { type: "file", path: p }); };
  const addFolders = (l) => { onChange([...value, ...l.map((x) => ({ type: "folder", path: x.path, server_id: x.server_id }))]); toast(`${l.length} folder(s) added`); };
  // XC VM style: every video file of the folder, in name order
  const addFolder = async ({ server_id, path }) => {
    try {
      const r = await api("/admin/vod_browse", { method: "POST", body: { server_id, path } });
      const vids = (r.files || []).filter((x) => x.kind === "video").map((x) => x.path || `${r.path.replace(/\/$/, "")}/${x.name}`).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
      if (!vids.length) { toast("No video file in this folder", "err"); return; }
      onChange([...value, ...vids.map((p) => ({ type: "file", path: p }))]);
      toast(`${vids.length} file(s) added`);
    } catch (e) { toast(e.message, "err"); }
  };
  const move = (i, d) => { const a = [...value]; [a[i], a[i + d]] = [a[i + d], a[i]]; onChange(a); };
  return (
    <div className="space-y-2" data-testid="playlist-field">
      <div className="flex flex-wrap items-center gap-3 rounded-md border border-blue-500/30 bg-blue-500/5 p-3" data-testid="playlist-folders-cta">
        <Button variant="primary" icon={FolderTree} disabled={!servers.length} onClick={() => setBrowse("folders")} data-testid="playlist-choose-folders-btn">Choose folders on the servers</Button>
        <span className="text-[11px] text-slate-400">Pick a server, then tick its folders: every video plays in name order, sub folders included.</span>
      </div>
      <div className="rounded-md border border-white/10 divide-y divide-white/5 max-h-60 overflow-y-auto" data-testid="playlist-items">
        {value.length === 0 && <div className="p-3 text-[11px] text-slate-500" data-testid="playlist-empty">Nothing yet: choose folders on the servers above, or add movies, series or files below</div>}
        {value.map((it, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2 px-2 py-1.5" data-testid={`playlist-item-${i}`}>
            <span className={`text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded w-14 text-center ${it.type === "folder" ? "bg-amber-500/15 text-amber-200" : "bg-slate-800 text-slate-300"}`}>{it.type}</span>
            <span className="flex-1 min-w-0 truncate text-xs font-mono" title={it.path || it.name}>{it.type === "file" || it.type === "folder" ? it.path : it.name || `#${it.id}`}</span>
            {it.type === "folder" && <FolderInfo it={it} i={i} server={mainId} />}
            <IconBtn icon={ArrowUp} title="Up" disabled={i === 0} onClick={() => move(i, -1)} data-testid={`playlist-up-${i}`} />
            <IconBtn icon={ArrowDown} title="Down" disabled={i === value.length - 1} onClick={() => move(i, 1)} data-testid={`playlist-down-${i}`} />
            <IconBtn icon={Trash2} title="Remove" tone="danger" onClick={() => onChange(value.filter((_, j) => j !== i))} data-testid={`playlist-remove-${i}`} />
          </div>
        ))}
      </div>
      <div className="flex gap-2">
        <Select className="w-52" value={type} options={ITEM_TYPES} onChange={(e) => { setType(e.target.value); setQ(""); }} data-testid="playlist-add-type" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} data-testid="playlist-add-input"
          placeholder={type === "file" ? "/home/vod/clip.mkv (TS, MP4 or MKV)" : type === "folder" ? "/home/vod/My Series (full path of the folder)" : `Search a ${type === "movie" ? "movie" : "series"} by name`}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (onServer) addItem(); } }} />
        {onServer && <Button icon={Plus} disabled={!q.trim()} onClick={addItem} data-testid="playlist-add-file-btn">Add</Button>}
        {type === "file" && <Button icon={FolderOpen} disabled={!servers.length} onClick={() => setBrowse(true)} data-testid="playlist-browse-btn">Browse</Button>}
        {type === "folder" && <Button icon={FolderTree} disabled={!servers.length} onClick={() => setBrowse("folders")} data-testid="playlist-browse-folders-btn">Choose folders</Button>}
      </div>
      {type === "folder" && <p className="text-[11px] text-slate-500" data-testid="playlist-folder-hint">Each folder plays all its videos, sub folders included, in name order (Saison 2 before Saison 10), then the next item. The folder is read again at every loop: new files play, removed ones are skipped.</p>}
      <FileBrowser open={browse === true} onClose={() => setBrowse(false)} servers={servers} onPick={({ path }) => add({ type: "file", path })}
        onFolder={addFolder} folderLabel="Add every video of this folder" />
      <FileBrowser open={browse === "folders"} mode="folders" onClose={() => setBrowse(false)} servers={servers} onPickMany={addFolders} />
      {found.length > 0 && (
        <div className="rounded-md border border-white/10 divide-y divide-white/5 max-h-48 overflow-y-auto" data-testid="playlist-search-results">
          {found.map((i) => (
            <button type="button" key={i.id} onClick={() => add({ type, id: i.id, name: i.name })} data-testid={`playlist-result-${i.id}`}
              className="w-full flex items-center justify-between gap-2 px-2 py-1.5 text-left text-xs hover:bg-white/5 transition-colors">
              <span className="truncate">{i.name}</span><span className="text-[10px] text-slate-500 shrink-0">{i.category || ""}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* VOD subtitles: SRT or WebVTT files (path on the server or URL), sent to apps as WebVTT */
export function SubtitlesField({ value = [], onChange }) {
  const set = (i, k, x) => onChange(value.map((s, j) => (j === i ? { ...s, [k]: x } : s)));
  return (
    <div className="space-y-2" data-testid="subtitles-field">
      {value.map((s, i) => (
        <div key={i} className="flex gap-2" data-testid={`subtitle-row-${i}`}>
          <div className="w-16 shrink-0"><Input value={s.lang || ""} onChange={(e) => set(i, "lang", e.target.value)} placeholder="fr" data-testid={`subtitle-lang-${i}`} /></div>
          <div className="w-28 shrink-0"><Input value={s.label || ""} onChange={(e) => set(i, "label", e.target.value)} placeholder="Français" data-testid={`subtitle-label-${i}`} /></div>
          <Input className="min-w-0" value={s.path || ""} onChange={(e) => set(i, "path", e.target.value)} placeholder="/home/vod/movie.fr.srt or https://…/movie.vtt" data-testid={`subtitle-path-${i}`} />
          <IconBtn icon={Trash2} title="Remove" tone="danger" onClick={() => onChange(value.filter((_, j) => j !== i))} data-testid={`subtitle-remove-${i}`} />
        </div>
      ))}
      <Button icon={Plus} onClick={() => onChange([...value, { lang: "", label: "", path: "" }])} data-testid="subtitle-add-btn">Add a subtitle</Button>
    </div>
  );
}

export const cleanSubs = (a) => (a || []).filter((s) => (s.path || "").trim()).map((s) => ({ lang: (s.lang || "und").trim() || "und", label: (s.label || s.lang || "").trim(), path: s.path.trim() }));

/* expanded Live Streams row: what the engine sees right now (like XC_VM's stream info) */
const KIND = { hls: "HLS", dash: "DASH (MPD)", ts: "MPEG-TS", audio: "Audio (Icecast / HTTP)", playlist: "Created channel (files)" };
const hideUrls = (m) => (m || "").replace(/[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s"']+/g, "[address]");

const Box = ({ icon: Icon, title, children, testid }) => (
  <div className="rounded-md border border-white/10 bg-side/60 p-3 min-w-0" data-testid={testid}>
    <div className="flex items-center gap-1.5 mb-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400"><Icon className="w-3.5 h-3.5 text-blue-400" />{title}</div>
    {children}
  </div>
);
const KV = ({ k, v, testid, tone = "text-slate-200" }) => (
  <div className="flex justify-between gap-3 py-0.5 text-[11px]"><span className="text-slate-500 shrink-0">{k}</span><span className={`font-mono text-right break-words min-w-0 ${tone}`} data-testid={testid}>{v ?? "—"}</span></div>
);

export function StreamDetails({ r, lookups = {}, onProbe }) {
  const st = r._st;
  const i = st?.info || {};
  const srv = (id) => (lookups.servers || []).find((x) => x.id === id)?.name || `#${id}`;
  const tree = r.server_tree || {};
  const nodes = st?.nodes || [];
  const on = st && st.status === "online";
  return (
    <div className="p-2 sm:p-3 space-y-3 whitespace-normal" data-testid={`stream-details-${r.id}`} onClick={(e) => e.stopPropagation()}>
      {!st && (
        <div className="text-[11px] text-slate-400" data-testid={`stream-details-idle-${r.id}`}>
          {r.enabled ? "The channel is not running on any server right now (on-demand channels start with the first viewer). Use the source test to read the source now." : "The channel is disabled."}
        </div>
      )}
      <DrmWarning st={st} testid={`stream-details-warning-${r.id}`} />
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2 sm:gap-3">
        <Box icon={Radio} title="Stream" testid={`stream-details-stream-${r.id}`}>
          <div className="mb-1.5"><Status value={!r.enabled ? "disabled" : st ? st.status : "idle"} testid={`stream-details-status-${r.id}`} /></div>
          <KV k="Uptime" v={on && st.uptime ? fmt.dur(st.uptime) : "—"} testid={`stream-details-uptime-${r.id}`} />
          <KV k="Viewers" v={st ? String(st.viewers ?? 0) : "0"} testid={`stream-details-viewers-${r.id}`} tone="text-blue-300" />
          <KV k="Bitrate" v={on ? fmt.kbps(st.bps) : "—"} testid={`stream-details-bitrate-${r.id}`} />
          <KV k="Input" v={KIND[st?.kind] || (r.stream_type === "created" ? KIND.playlist : "—")} testid={`stream-details-kind-${r.id}`} />
          {r.stream_type !== "created" && <KV k="Source in use" v={st ? `${st.source} of ${st.sources}` : `${(r.sources || []).length} configured`} testid={`stream-details-source-${r.id}`} />}
          <KV k="Taken from" v={st ? (st.via === "parent" ? "Parent server (loopback)" : "Source") : "—"} testid={`stream-details-via-${r.id}`} />
          {st?.error ? <KV k="Last error" v={hideUrls(st.error)} tone="text-rose-300" testid={`stream-details-error-${r.id}`} /> : null}
        </Box>
        <Box icon={Video} title="Video" testid={`stream-details-video-${r.id}`}>
          {i.video ? (
            <>
              <KV k="Codec" v={i.video} testid={`stream-details-vcodec-${r.id}`} tone="text-emerald-300" />
              <KV k="Resolution" v={i.width ? `${i.width} × ${i.height}` : "—"} testid={`stream-details-res-${r.id}`} />
              <KV k="Frame rate" v={i.fps ? `${Math.round(i.fps * 100) / 100} fps` : "—"} testid={`stream-details-fps-${r.id}`} />
            </>
          ) : <div className="text-[11px] text-slate-500" data-testid={`stream-details-novideo-${r.id}`}>{on ? (r.stream_type === "radio" ? "Radio: audio only" : "Reading the stream…") : "Shown while the channel runs"}</div>}
          {st?.tracks ? <div className="mt-1.5 pt-1.5 border-t border-white/5 text-[10px] font-mono text-slate-400 break-words whitespace-normal" data-testid={`stream-details-renditions-${r.id}`}>{st.tracks}</div> : null}
        </Box>
        <Box icon={AudioLines} title="Audio & subtitles" testid={`stream-details-audio-${r.id}`}>
          {(i.audio || []).length ? i.audio.map((a, n) => (
            <KV key={n} k={`Track ${n + 1}${a.lang ? ` · ${a.lang}` : ""}`} v={[a.codec, a.channels ? `${a.channels}ch` : "", a.rate ? `${a.rate / 1000} kHz` : ""].filter(Boolean).join(" · ")} tone="text-amber-200" testid={`stream-details-atrack-${r.id}-${n}`} />
          )) : <div className="text-[11px] text-slate-500">{on ? "No audio found yet" : "Shown while the channel runs"}</div>}
          <KV k="Subtitles" v={String(i.subtitles || 0)} testid={`stream-details-subs-${r.id}`} />
        </Box>
        <Box icon={Server} title="Servers" testid={`stream-details-servers-${r.id}`}>
          {(r.server_ids || []).map((id) => {
            const n = nodes.find((x) => x.id === id);
            return (
              <div key={id} className="flex items-center justify-between gap-2 py-0.5 text-[11px]" data-testid={`stream-details-node-${r.id}-${id}`}>
                <span className="truncate">{srv(id)}{tree[String(id)] ? <span className="text-slate-500"> ← {srv(tree[String(id)])}</span> : null}</span>
                <span className="flex items-center gap-2 shrink-0">{n ? <><span className="font-mono text-blue-300">{n.viewers || 0}</span><Status value={n.status || "idle"} /></> : <Status value="idle" />}</span>
              </div>
            );
          })}
          <div className="mt-1.5 pt-1.5 border-t border-white/5">
            <KV k="Mode" v={r.always_on ? "24/7" : "On demand"} />
            <KV k="Timeshift" v={r.tv_archive ? `${r.tv_archive_days} day${r.tv_archive_days > 1 ? "s" : ""} on ${srv(r.archive_server_id)}${st?.recording ? " · recording" : ""}` : "Off"} testid={`stream-details-timeshift-${r.id}`} />
            {st?.recordings ? <KV k="Recordings" v={`${st.recordings} in progress`} tone="text-rose-300" /> : null}
            {r.drm_key_count || st?.drm ? <KV k="ClearKey" v={`${r.drm_key_count || 0} key(s)${st?.drm?.missing ? ` · ${st.drm.missing} missing` : ""}`} tone={st?.drm?.missing ? "text-rose-300" : "text-slate-200"} testid={`stream-details-drm-${r.id}`} /> : null}
            {st?.drm?.kids?.length ? <div className="pt-1"><DrmKids drm={st.drm} testid={`stream-details-kids-${r.id}`} /></div> : null}
            <KV k="TV guide" v={r.epg_channel_id || "—"} />
          </div>
        </Box>
      </div>
      {r.stream_type !== "created" && <Button icon={Gauge} onClick={onProbe} data-testid={`stream-details-probe-${r.id}`}>Full source test</Button>}
    </div>
  );
}
