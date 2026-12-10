import { useEffect, useState } from "react";
import { api } from "../api";
import { Button, Input, Select, Toggle, cx } from "../ui";
import { LogoLibrary } from "./LogoLibrary";

const POS = [["tr", "Top right"], ["tl", "Top left"], ["br", "Bottom right"], ["bl", "Bottom left"]];
const RES = [["auto", "Automatic (Settings, 576 lines by default)"], ["source", "As the source (no resize)"], ["1080", "1080p at most"], ["720", "720p at most"], ["576", "576p at most"], ["480", "480p at most"], ["360", "360p at most"]];
const QUALITY = [["eco", "Economy (smaller)"], ["normal", "Normal"], ["high", "High (bigger)"]];
const FPS = [["0", "As the source"], ["30", "30 at most"], ["25", "25 at most"]];
const HW = [["auto", "Automatic (GPU when the server has one)"], ["cpu", "CPU only"]];
const DEF = { on: true, res: "auto", quality: "normal", fps: 0, hw: "auto", url: "", logo_id: 0, pos: "tr", size: 10, opacity: 85 };
const ENGINE = { nvenc: "NVIDIA NVENC", vaapi: "Intel Quick Sync (VA-API)", nvdec: "NVIDIA NVDEC", cpu: "CPU" };
const STATE = {
  on: ["Transcoding", "text-emerald-300"], starting: ["Starting (waits for the next keyframe)", "text-sky-300"],
  paused: ["Paused", "text-amber-300"], error: ["Error", "text-rose-300"], off: ["Off", "text-rose-300"],
};
const opts = (l) => l.map(([value, label]) => ({ value, label }));

/* live state of the transcode on the server that plays the channel */
function TranscodeState({ id }) {
  const [st, setSt] = useState(null);
  useEffect(() => {
    if (!id) return undefined;
    const get = () => api("/admin/stream_status").then((m) => setSt(m[id]?.logo || null)).catch(() => {});
    get();
    const t = setInterval(get, 3000);
    return () => clearInterval(t);
  }, [id]);
  if (!st) return <p className="text-[11px] text-slate-500" data-testid="transcode-state">Não está rodando agora: a transcodificação inicia com o canal.</p>;
  const [label, tone] = STATE[st.state] || [st.state, "text-slate-300"];
  const nums = st.state === "on" ? [st.width && `${st.width}×${st.height}`, st.fps && `${st.fps} fps`, typeof st.cores === "number" && `${st.cores} CPU cores`, st.kbps && `${st.kbps} kb/s`,
    st.enc && `encode ${ENGINE[st.enc] || st.enc}`, st.dec && `decode ${ENGINE[st.dec] || st.dec}`].filter(Boolean) : [];
  return (
    <p className="text-[11px]" data-testid="transcode-state">
      <span className={`font-medium ${tone}`}>{label}</span>
      {nums.length ? <span className="font-mono text-slate-400"> · {nums.join(" · ")}</span> : null}
      {st.message ? <span className="text-slate-400"> · {st.message}</span> : null}
    </p>
  );
}

const Pick = ({ label, testid, value, onChange, options }) => (
  <label className="text-[11px] text-slate-400 space-y-1">
    <span>{label}</span>
    <Select data-testid={testid} value={value} onChange={(e) => onChange(e.target.value)} options={opts(options)} />
  </label>
);

function LogoFields({ o, put, set, logo }) {
  const [src, setSrc] = useState(o.url && !(o.logo_id > 0) ? "url" : "lib");
  const tab = (k, label) => (
    <button type="button" onClick={() => setSrc(k)} data-testid={`logo-source-${k}`}
      className={cx("h-7 px-3 rounded-md text-[11px] font-semibold transition-colors", src === k ? "bg-orange-500/20 text-orange-200" : "text-slate-400 hover:text-white hover:bg-white/5")}>{label}</button>
  );
  return (
    <div className="space-y-2.5 pl-3 border-l border-slate-700/60" data-testid="transcode-logo-fields">
      <div className="flex gap-1">{tab("lib", "From the library")}{tab("url", "From an address")}</div>
      {src === "lib" ? (
        <LogoLibrary value={o.logo_id || 0} onPick={(id) => set({ logo_id: id, url: "", logo: true })} />
      ) : (
        <div className="flex gap-2">
          <Input data-testid="overlay-url" value={o.url ?? ""} placeholder="https://…/logo.png (PNG with transparency)" onChange={(e) => set({ url: e.target.value, logo_id: 0, logo: true })} />
          {logo && logo !== o.url ? <Button type="button" onClick={() => set({ url: logo, logo_id: 0, logo: true })} data-testid="overlay-use-channel-logo">Usar o logo do canal</Button> : null}
        </div>
      )}
      <div className="grid grid-cols-3 gap-2">
        <Pick label="Posição" testid="overlay-pos" value={o.pos || "tr"} onChange={(x) => put("pos", x)} options={POS} />
        <label className="text-[11px] text-slate-400 space-y-1">
          <span>Altura (% da imagem)</span>
          <Input data-testid="overlay-size" type="number" min={3} max={30} value={o.size ?? 10} onChange={(e) => put("size", Number(e.target.value))} />
        </label>
        <label className="text-[11px] text-slate-400 space-y-1">
          <span>Opacidade (%)</span>
          <Input data-testid="overlay-opacity" type="number" min={10} max={100} value={o.opacity ?? 85} onChange={(e) => put("opacity", Number(e.target.value))} />
        </label>
      </div>
    </div>
  );
}

/* Transcode (beta): the engine decodes and encodes the picture again in pure Go (no ffmpeg), logo optional */
export function TranscodeField({ v, set }) {
  const o = v.overlay || {};
  const on = o.on === true || !!o.url || o.logo_id > 0;
  const put = (k, x) => set("overlay", { ...DEF, ...o, on: true, [k]: x });
  const many = (m) => set("overlay", { ...DEF, ...o, on: true, ...m });
  const logoOn = o.logo_id > 0 || !!o.url || o.logo === true;
  return (
    <div className="space-y-3" data-testid="transcode-field">
      <div className="flex items-center gap-2">
        <Toggle testid="transcode-enabled" checked={on} label="Transcodificar este canal em Go" onChange={(x) => set("overlay", x ? { ...DEF, ...o, on: true } : {})} />
        <span className="rounded-full border border-amber-400/40 bg-amber-400/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-amber-300" data-testid="transcode-beta-badge">Beta</span>
      </div>
      {on ? (
        <div className="space-y-3">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
            <Pick label="Resolução" testid="transcode-res" value={o.res || "auto"} onChange={(x) => put("res", x)} options={RES} />
            <Pick label="Qualidade / bitrate" testid="transcode-quality" value={o.quality || "normal"} onChange={(x) => put("quality", x)} options={QUALITY} />
            <Pick label="Quadros por segundo" testid="transcode-fps" value={String(o.fps || 0)} onChange={(x) => put("fps", Number(x))} options={FPS} />
            <Pick label="Hardware" testid="transcode-hw" value={o.hw || "auto"} onChange={(x) => put("hw", x)} options={HW} />
          </div>
          <Toggle testid="overlay-enabled" checked={logoOn} label="Adicionar um logo na imagem"
            onChange={(x) => many(x ? { logo: true } : { url: "", logo_id: 0, logo: false })} />
          {logoOn ? <LogoFields o={o} put={put} set={many} logo={v.logo} /> : null}
          {v.id ? <TranscodeState id={v.id} /> : null}
        </div>
      ) : null}
    </div>
  );
}
