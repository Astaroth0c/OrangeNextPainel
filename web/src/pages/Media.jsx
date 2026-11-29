import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, AudioLines, Gauge, Plus, Radio, Server, Trash2, Video } from "lucide-react";
import { api, fmt } from "../api";
import { Button, IconBtn, Input, Modal, Select, Status, useToast } from "../ui";

/* stream technical information (native engine probe, no ffprobe) */
export const infoLine = (i) => !i ? "" : [
  i.video, i.width ? `${i.width}×${i.height}` : "", i.fps ? `${Math.round(i.fps * 100) / 100} fps` : "",
  ...(i.audio || []).map((a) => [a.codec, a.channels ? `${a.channels}ch` : "", a.rate ? `${a.rate / 1000} kHz` : "", a.lang].filter(Boolean).join(" ")),
  i.subtitles ? `${i.subtitles} subtitle track(s)` : "",
].filter(Boolean).join(" · ");

const Row = ({ k, children, testid }) => (
  <div className="flex gap-3 py-1.5 border-b border-white/5 text-xs"><span className="w-28 shrink-0 text-slate-500">{k}</span><span className="font-mono text-slate-200" data-testid={testid}>{children}</span></div>
);

export function ProbeResult({ res }) {
  if (!res) return null;
  if (!res.ok) return <div className="text-xs text-rose-300" data-testid="probe-error">{res.sources > 1 ? `None of the ${res.sources} sources answered` : "The source did not answer"}: {res.error}</div>;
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

/* "Test the source" inside the channel form: uses what is typed (saved ClearKey keys stay on the server) */
export function ProbeField({ v }) {
  const [open, setOpen] = useState(false);
  const src = (v.sources || []).map((s) => s.trim()).find(Boolean) || "";
  const body = { stream_id: v.id || 0, source: src, proxy_id: v.proxy_id ?? null, user_agent: v.user_agent || "", headers: v.headers || "", drm_keys: v.drm_keys || "", server_id: (v.server_ids || [])[0] || 1 };
  return (
    <>
      <Button icon={Gauge} disabled={!src} onClick={() => setOpen(true)} data-testid="stream-probe-form-btn">Test the first source</Button>
      <ProbeModal open={open} body={body} title="Source test" onClose={() => setOpen(false)} />
    </>
  );
}

/* created channel: movies, whole series or files played one after another in a loop */
const ITEM_TYPES = [{ value: "movie", label: "Movie" }, { value: "series", label: "Series (every episode)" }, { value: "file", label: "File on the server" }];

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
  const move = (i, d) => { const a = [...value]; [a[i], a[i + d]] = [a[i + d], a[i]]; onChange(a); };
  return (
    <div className="space-y-2" data-testid="playlist-field">
      <div className="rounded-md border border-white/10 divide-y divide-white/5 max-h-60 overflow-y-auto" data-testid="playlist-items">
        {value.length === 0 && <div className="p-3 text-[11px] text-slate-500" data-testid="playlist-empty">Nothing yet: add movies, series or files below</div>}
        {value.map((it, i) => (
          <div key={i} className="flex items-center gap-2 px-2 py-1.5" data-testid={`playlist-item-${i}`}>
            <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 w-14 text-center">{it.type}</span>
            <span className="flex-1 min-w-0 truncate text-xs font-mono">{it.type === "file" ? it.path : it.name || `#${it.id}`}</span>
            <IconBtn icon={ArrowUp} title="Up" disabled={i === 0} onClick={() => move(i, -1)} data-testid={`playlist-up-${i}`} />
            <IconBtn icon={ArrowDown} title="Down" disabled={i === value.length - 1} onClick={() => move(i, 1)} data-testid={`playlist-down-${i}`} />
            <IconBtn icon={Trash2} title="Remove" tone="danger" onClick={() => onChange(value.filter((_, j) => j !== i))} data-testid={`playlist-remove-${i}`} />
          </div>
        ))}
      </div>
      <div className="flex gap-2">
        <Select className="w-52" value={type} options={ITEM_TYPES} onChange={(e) => { setType(e.target.value); setQ(""); }} data-testid="playlist-add-type" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} data-testid="playlist-add-input"
          placeholder={type === "file" ? "/home/vod/clip.mkv (TS, MP4 or MKV)" : `Search a ${type === "movie" ? "movie" : "series"} by name`}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (type === "file" && q.trim()) add({ type: "file", path: q.trim() }); } }} />
        {type === "file" && <Button icon={Plus} disabled={!q.trim()} onClick={() => add({ type: "file", path: q.trim() })} data-testid="playlist-add-file-btn">Add</Button>}
      </div>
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
            {r.drm_key_count ? <KV k="ClearKey" v={`${r.drm_key_count} key(s)`} /> : null}
            <KV k="TV guide" v={r.epg_channel_id || "—"} />
          </div>
        </Box>
      </div>
      {r.stream_type !== "created" && <Button icon={Gauge} onClick={onProbe} data-testid={`stream-details-probe-${r.id}`}>Full source test</Button>}
    </div>
  );
}
