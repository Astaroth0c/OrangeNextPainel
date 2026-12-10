import { useState } from "react";
import { AudioLines, Captions, Film, ScanSearch } from "lucide-react";
import { api } from "../api";
import { srcModes } from "./Media";
import { Button, Field, Input, Modal, Select, Toggle, cx, useToast } from "../ui";

/* Map tab: the admin picks the one video quality, the audio tracks and the subtitles clients receive */
const clean = (a) => (a || []).map((s) => s.trim()).filter(Boolean);
const pretty = (id) => {
  if (id === "*:*:*" || id === "*:*") return "all";
  const [l, c, r] = id.replace(/#\d+$/, "").split(":");
  return [l === "*" ? "any language" : l, c === "*" ? "" : (c || "").toUpperCase(), r === "*" ? "+ AD" : r ? `(${r})` : ""].filter(Boolean).join(" ");
};
const isRule = (l) => (l || []).some((x) => x.includes("*"));
const OFF = "-";
const subsText = (l) => (!l?.length ? "all subtitles offered" : l[0] === OFF ? "no subtitles" : `subtitles ${l.map(pretty).join(", ")}`);
const summary = (t) => [(t.video ? `${t.video.split("@")[0]}p` : "Best quality") + (t.adaptive ? ", adaptive (beta)" : "") + (t.rs_all ? ", every quality for restreamers (beta)" : ""), t.audio?.length ? t.audio.map(pretty).join(", ") : "first audio track", subsText(t.subs)].join(" · ");

function Choice({ on, radio, label, sub, onClick, testid }) {
  return (
    <button type="button" onClick={onClick} data-testid={testid}
      className={cx("flex items-center gap-2.5 w-full text-left rounded-md border px-3 py-2 transition-colors", on ? "border-orange-500/50 bg-orange-600/15" : "border-white/10 hover:border-white/25")}>
      <span className={cx("w-3.5 h-3.5 shrink-0 border flex items-center justify-center", radio ? "rounded-full" : "rounded-sm", on ? "border-orange-400 bg-orange-500" : "border-slate-500")}>
        {on && <span className={cx("w-1.5 h-1.5 bg-white", radio ? "rounded-full" : "rounded-[1px]")} />}
      </span>
      <span className="min-w-0"><span className="block text-xs text-slate-100 truncate">{label}</span>{sub && <span className="block text-[10px] font-mono text-slate-500 truncate">{sub}</span>}</span>
    </button>
  );
}

function Group({ icon: Icon, title, note, children, testid }) {
  return (
    <div className="space-y-1.5" data-testid={testid}>
      <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400"><Icon className="w-3.5 h-3.5" />{title}</div>
      <div className="grid sm:grid-cols-2 gap-1.5">{children}</div>
      {note && <p className="text-[11px] text-amber-300/90">{note}</p>}
    </div>
  );
}

/* Every quality for restreamers: DASH channels with several qualities, in their HLS link (the engine checks) */
function RsAll({ scan, t, put }) {
  const can = scan.kind === "dash" && scan.video.length > 1;
  if (!can && !t.rs_all) return null;
  return (
    <div className="space-y-1.5" data-testid="tracks-rsall">
      {can && <Toggle checked={!!t.rs_all} onChange={(x) => put("rs_all", x)} label="Todas as qualidades para restreamers (beta)" testid="tracks-rsall-toggle" />}
      <p className="text-[11px] text-slate-500" data-testid="tracks-rsall-note">{can
        ? "Beta. Restreamer lines get every quality of this source in the channel's HLS link (.m3u8), up to the quality chosen here and never above what the channel plays when adaptive quality lowers it. Each restreamer turns it on per channel on its own NexPanel, with Adaptive quality on that channel: it then switches quality to its own connection. Restreamers without it, and other lines, keep one quality."
        : scan.kind === "dash"
          ? "Every quality for restreamers is on, but this source has a single quality: restreamers get that one."
          : "Every quality for restreamers is on, but it works for DASH sources only: restreamers of this source get one quality."}</p>
      {!can && <button type="button" className="text-[11px] text-orange-400 hover:underline" onClick={() => put("rs_all", false)} data-testid="tracks-rsall-off-btn">Desativar</button>}
    </div>
  );
}

/* Adaptive quality: DASH or HLS sources with several qualities (the engine ignores it elsewhere) */
function Adaptive({ scan, t, put }) {
  const can = (scan.kind === "dash" || scan.kind === "hls") && scan.video.length > 1;
  if (!can && !t.adaptive) return null;
  return (
    <div className="space-y-1.5" data-testid="tracks-adaptive">
      {can && <Toggle checked={!!t.adaptive} onChange={(x) => put("adaptive", x)} label="Qualidade adaptativa (beta)" testid="tracks-adaptive-toggle" />}
      <p className="text-[11px] text-slate-500" data-testid="tracks-adaptive-note">{can
        ? "Beta. For a server with a slow connection, or when the source's segments reach your server too slowly: the channel steps down to a lower quality so the stream does not cut, and goes back up after 30 s of stable bandwidth. It does not adapt the quality to each client: every viewer of the channel gets the same picture. It steps down only when less than half of the DASH buffer (Settings, or the live delay profile's) is ready and the connection cannot keep up: a short cut of the link the buffer covers changes nothing (from 60 fps, to a 60 fps quality first when the source has one), never above the quality chosen here. On a NexPanel channel opened to restreamers (HLS link), it also asks for every quality. A backup source with a single quality plays normally."
        : "Adaptive quality is on, but this source has a single quality: it has no effect."}</p>
      {!can && <button type="button" className="text-[11px] text-orange-400 hover:underline" onClick={() => put("adaptive", false)} data-testid="tracks-adaptive-off-btn">Desativar</button>}
    </div>
  );
}

function ScanChoices({ scan, t, put, toast }) {
  const vids = scan.video.map((x) => x.id), auds = scan.audio.map((x) => x.id), sids = scan.subs.map((x) => x.id);
  // exact choices are shown as saved; rules ("any AAC"...) and vanished ids as the engine applies them
  const exactV = vids.includes(t.video), exactA = t.audio?.length > 0 && t.audio.every((x) => auds.includes(x)), exactS = t.subs?.length > 0 && t.subs.every((x) => x === OFF || sids.includes(x));
  const effA = exactA ? t.audio : scan.audio.filter((x) => x.on).map((x) => x.id);
  const subs = exactS ? t.subs.filter((x) => x !== OFF) : scan.subs.filter((x) => x.on).map((x) => x.id);
  const flipS = (id) => { const n = subs.includes(id) ? subs.filter((y) => y !== id) : sids.filter((y) => subs.includes(y) || y === id); put("subs", n.length ? n : [OFF]); };
  const vOn = (x) => !!t.video && (exactV ? t.video === x.id : x.on);
  const aNote = !t.audio?.length || exactA ? null : isRule(t.audio) ? `Rule for many channels: ${t.audio.map(pretty).join(", ")}. Checked = what this channel sends.` : "The saved audio choice is no longer in the source: the first track is used.";
  const flipA = (id) => {
    const n = effA.includes(id) ? effA.filter((x) => x !== id) : auds.filter((x) => effA.includes(x) || x === id);
    if (!n.length) { toast("Keep at least one audio track", "err"); return; }
    put("audio", n);
  };
  return (
    <div className="space-y-4" data-testid="tracks-choices">
      {scan.note && <p className="text-[11px] text-slate-400" data-testid="tracks-note">{scan.note}</p>}
      {scan.video.length > 0 && (
        <Group icon={Film} title="Qualidade de vídeo (uma)" testid="tracks-video" note={t.video && !exactV ? `Saved as ${t.video.split("@")[0]}p: the closest quality of this source is checked.` : null}>
          <Choice radio on={!t.video} label="Melhor disponível" sub="segue a fonte" onClick={() => put("video", "")} testid="tracks-video-best" />
          {scan.video.map((x, i) => <Choice radio key={x.id} on={vOn(x)} label={x.label} onClick={() => put("video", x.id)} testid={`tracks-video-${i}`} />)}
        </Group>
      )}
      <Adaptive scan={scan} t={t} put={put} />
      <RsAll scan={scan} t={t} put={put} />
      {scan.audio.length > 0 && (
        <Group icon={AudioLines} title="Faixas de áudio" testid="tracks-audio" note={aNote}>
          {scan.audio.map((x, i) => <Choice key={x.id} on={effA.includes(x.id)} label={x.label} sub={[x.codec, x.kbps ? `${x.kbps} kb/s` : ""].filter(Boolean).join(" · ")} onClick={() => flipA(x.id)} testid={`tracks-audio-${i}`} />)}
        </Group>
      )}
      <Group icon={Captions} title="Legendas" testid="tracks-subs" note={t.subs?.length && !exactS && isRule(t.subs) ? `Rule for many channels: subtitles ${t.subs.map(pretty).join(", ")}.` : null}>
        {scan.subs.length > 0 && <p className="sm:col-span-2 text-[11px] text-slate-500" data-testid="tracks-subs-default">{t.subs?.length ? "Checked subtitles are offered in the client's app (off at start)." : "Default: every subtitle is offered in the client's app, off at start. Uncheck all to send none."}</p>}
        {scan.subs.length === 0 && <span className="text-[11px] text-slate-500" data-testid="tracks-subs-none">Esta fonte não tem legendas.</span>}
        {scan.subs.map((x, i) => <Choice key={x.id} on={subs.includes(x.id)} label={x.label} sub={x.lang} onClick={() => flipS(x.id)} testid={`tracks-sub-${i}`} />)}
      </Group>
    </div>
  );
}

export function TracksField({ v, set }) {
  const toast = useToast();
  const [scan, setScan] = useState(null);
  const [busy, setBusy] = useState(false);
  const t = v.tracks || {};
  const put = (k, x) => set("tracks", { ...t, [k]: x });
  const run = async () => {
    setBusy(true);
    try {
      const r = await api("/admin/tracks", { method: "POST", body: { stream_id: v.id || 0, sources: clean(v.sources), source_proxy: srcModes(v), proxy_id: v.proxy_id ?? null, user_agent: v.user_agent || "",
        headers: v.headers || "", drm_keys: v.drm_keys || "", tracks: t, server_id: (v.server_ids || [])[0] || 1 } });
      // an engine before 1.5.0 sends no lists for an MPEG-TS source (null): the page went blank (GitHub #9)
      if (r.ok) setScan({ ...r, video: r.video || [], audio: r.audio || [], subs: r.subs || [] }); else toast(r.error || "The source could not be read", "err");
    } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  return (
    <div className="space-y-4" data-testid="tracks-field">
      <div className="flex flex-wrap items-center gap-3">
        <Button icon={ScanSearch} loading={busy} disabled={!clean(v.sources).length} onClick={run} data-testid="tracks-scan-btn">{scan ? "Scan again" : "Scan the source"}</Button>
        <span className="text-[11px] font-mono text-slate-400" data-testid="tracks-summary">{summary(t)}</span>
      </div>
      {scan ? <ScanChoices scan={scan} t={t} put={put} toast={toast} /> : <p className="text-[11px] text-slate-500">Analise a fonte para listar qualidades, faixas de áudio e legendas.</p>}
    </div>
  );
}

/* Map for many channels: rules that fit every source (closest quality, audio by language / format, subtitles by language) */
const KEEP = "keep";
const QUALITIES = [[KEEP, "Don't change"], ["", "Best available"], ...["2160", "1080", "720", "576", "540", "480", "360"].map((h) => [h, `${h}p (or the closest lower)`])];
const AUDIO_MODES = [[KEEP, "Don't change"], ["first", "First track only (default)"], ["all", "Every track"], ["rule", "By language / format…"]];
const FORMATS = [["*", "Any format"], ["aac", "AAC"], ["eac3", "E-AC-3 (Dolby)"], ["ac3", "AC-3"], ["mp3", "MP3"]];
const ADAPTIVE = [[KEEP, "Don't change"], ["on", "On (slow server connection or segments arriving too slowly; DASH or HLS with several qualities)"], ["off", "Desligado"]];
const RS_ALL = [[KEEP, "Don't change"], ["on", "On (restreamer lines get every quality in HLS; DASH with several qualities)"], ["off", "Desligado"]];
const SUB_MODES = [[KEEP, "Don't change"], ["default", "Default (all offered)"], ["off", "Desligado"], ["all", "Every subtitle"], ["rule", "By language…"]];
const langs = (s) => [...new Set((s || "").toLowerCase().split(/[\s,;]+/).filter((x) => /^[a-z]{2,3}$/.test(x)))];
const opts = (l) => l.map(([value, label]) => ({ value, label }));

function bulkSet(f) {
  const set = {};
  if (f.video !== KEEP) set.video = f.video;
  if (f.adaptive !== KEEP) set.adaptive = f.adaptive === "on";
  if (f.rsAll !== KEEP) set.rs_all = f.rsAll === "on";
  if (f.audio === "first") set.audio = [];
  if (f.audio === "all") set.audio = ["*:*:*"];
  if (f.audio === "rule") set.audio = (langs(f.aLang).length ? langs(f.aLang) : ["*"]).map((l) => `${l}:${f.aFmt}:${f.aAD ? "*" : ""}`);
  if (f.subs === "default") set.subs = [];
  if (f.subs === "off") set.subs = [OFF];
  if (f.subs === "all") set.subs = ["*:*"];
  if (f.subs === "rule") set.subs = langs(f.sLang).map((l) => `${l}:*`);
  return set;
}

export function BulkMap({ open, ids, cats, onClose, onDone }) {
  const toast = useToast();
  const [f, setF] = useState({ scope: "sel", cat: "", video: KEEP, adaptive: KEEP, rsAll: KEEP, audio: KEEP, aLang: "", aFmt: "aac", aAD: false, subs: KEEP, sLang: "" });
  const [busy, setBusy] = useState(false);
  const up = (k) => (e) => setF({ ...f, [k]: e?.target ? e.target.value : e });
  const scope = ids.length ? f.scope : "cat";
  const set = bulkSet(f);
  const ready = Object.keys(set).length > 0 && (scope === "sel" || f.cat) && !(f.subs === "rule" && !langs(f.sLang).length);
  const apply = async () => {
    setBusy(true);
    try {
      const r = await api("/admin/streams/map", { method: "POST", body: scope === "sel" ? { ids, set } : { category_id: Number(f.cat), set } });
      toast(`${r.updated} channel(s) updated — each one restarts for a few seconds`); onDone();
    } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  return (
    <Modal open={open} onClose={onClose} title="Mapear para vários canais" testid="bulk-map-modal"
      footer={<><Button onClick={onClose} data-testid="bulk-map-cancel-btn">Cancelar</Button><Button variant="primary" loading={busy} disabled={!ready} onClick={apply} data-testid="bulk-map-apply-btn">Aplicar</Button></>}>
      <div className="grid sm:grid-cols-2 gap-3">
        <Field label="Aplicar a"><Select value={scope} onChange={up("scope")} data-testid="bulk-map-scope" options={opts([...(ids.length ? [["sel", `The ${ids.length} selected channel(s)`]] : []), ["cat", "Every channel of a category"]])} /></Field>
        {scope === "cat" && <Field label="Categoria"><Select value={f.cat} onChange={up("cat")} placeholder="Escolha…" data-testid="bulk-map-category" options={cats} /></Field>}
        <Field label="Qualidade de vídeo"><Select value={f.video} onChange={up("video")} data-testid="bulk-map-video" options={opts(QUALITIES)} /></Field>
        <Field label="Qualidade adaptativa (beta)" hint="Evita que a stream trave quando seu servidor demora a buscar a fonte; não é qualidade por cliente"><Select value={f.adaptive} onChange={up("adaptive")} data-testid="bulk-map-adaptive" options={opts(ADAPTIVE)} /></Field>
        <Field label="Todas as qualidades para restreamers (beta)" hint="Linhas de restreamer recebem todas as qualidades no link HLS, nunca acima da do canal"><Select value={f.rsAll} onChange={up("rsAll")} data-testid="bulk-map-rsall" options={opts(RS_ALL)} /></Field>
        <Field label="Áudio"><Select value={f.audio} onChange={up("audio")} data-testid="bulk-map-audio" options={opts(AUDIO_MODES)} /></Field>
        {f.audio === "rule" && <Field label="Formato de áudio"><Select value={f.aFmt} onChange={up("aFmt")} data-testid="bulk-map-audio-format" options={opts(FORMATS)} /></Field>}
        {f.audio === "rule" && <Field label="Idiomas de áudio (vazio = qualquer)"><Input value={f.aLang} onChange={up("aLang")} placeholder="fra, eng" data-testid="bulk-map-audio-lang" /></Field>}
        {f.audio === "rule" && <Field label="Áudio descrito"><div className="h-9 flex items-center"><Toggle checked={f.aAD} onChange={up("aAD")} label="Enviar também as faixas descritas" testid="bulk-map-audio-ad" /></div></Field>}
        <Field label="Legendas"><Select value={f.subs} onChange={up("subs")} data-testid="bulk-map-subs" options={opts(SUB_MODES)} /></Field>
        {f.subs === "rule" && <Field label="Idiomas das legendas"><Input value={f.sLang} onChange={up("sLang")} placeholder="fra" data-testid="bulk-map-subs-lang" /></Field>}
      </div>
      <p className="text-[11px] text-slate-500" data-testid="bulk-map-summary">{Object.keys(set).length ? `Sets ${[set.video !== undefined && (set.video ? `${set.video}p` : "best quality"), set.adaptive !== undefined && `adaptive quality ${set.adaptive ? "on" : "off"}`, set.rs_all !== undefined && `every quality for restreamers ${set.rs_all ? "on" : "off"}`, set.audio && (set.audio.length ? `audio ${set.audio.map(pretty).join(", ")}` : "first audio track"), set.subs && subsText(set.subs)].filter(Boolean).join(" · ")}. ` : "Nothing to change yet. "}A channel without a matching audio track sends its first one; a missing quality uses the closest lower one. Live channels only.</p>
    </Modal>
  );
}
