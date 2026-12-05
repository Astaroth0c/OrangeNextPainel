import { useEffect, useState } from "react";
import { api } from "../api";
import { Button, Input, Select, Toggle } from "../ui";

const POS = [["tr", "Top right"], ["tl", "Top left"], ["br", "Bottom right"], ["bl", "Bottom left"]];
const RES = [["auto", "Automatic (Settings, 576 lines by default)"], ["source", "As the source (no resize)"], ["1080", "1080p at most"], ["720", "720p at most"], ["576", "576p at most"], ["480", "480p at most"], ["360", "360p at most"]];
const QUALITY = [["eco", "Economy (smaller)"], ["normal", "Normal"], ["high", "High (bigger)"]];
const FPS = [["0", "As the source"], ["30", "30 at most"], ["25", "25 at most"]];
const DEF = { on: true, res: "auto", quality: "normal", fps: 0, url: "", pos: "tr", size: 10, opacity: 85 };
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
  if (!st) return <p className="text-[11px] text-slate-500" data-testid="transcode-state">Not running now: the transcode starts with the channel.</p>;
  const [label, tone] = STATE[st.state] || [st.state, "text-slate-300"];
  const nums = st.state === "on" ? [st.width && `${st.width}×${st.height}`, st.fps && `${st.fps} fps`, typeof st.cores === "number" && `${st.cores} CPU cores`, st.kbps && `${st.kbps} kb/s`].filter(Boolean) : [];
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

function LogoFields({ o, put, logo }) {
  return (
    <div className="space-y-2.5 pl-3 border-l border-slate-700/60" data-testid="transcode-logo-fields">
      <div className="flex gap-2">
        <Input data-testid="overlay-url" value={o.url ?? ""} placeholder="https://…/logo.png (PNG with transparency)" onChange={(e) => put("url", e.target.value)} />
        {logo && logo !== o.url ? <Button onClick={() => put("url", logo)} data-testid="overlay-use-channel-logo">Use the channel logo</Button> : null}
      </div>
      <div className="grid grid-cols-3 gap-2">
        <Pick label="Position" testid="overlay-pos" value={o.pos || "tr"} onChange={(x) => put("pos", x)} options={POS} />
        <label className="text-[11px] text-slate-400 space-y-1">
          <span>Height (% of the picture)</span>
          <Input data-testid="overlay-size" type="number" min={3} max={30} value={o.size ?? 10} onChange={(e) => put("size", Number(e.target.value))} />
        </label>
        <label className="text-[11px] text-slate-400 space-y-1">
          <span>Opacity (%)</span>
          <Input data-testid="overlay-opacity" type="number" min={10} max={100} value={o.opacity ?? 85} onChange={(e) => put("opacity", Number(e.target.value))} />
        </label>
      </div>
    </div>
  );
}

/* Transcode (beta): the engine decodes and encodes the picture again in pure Go (no ffmpeg), logo optional */
export function TranscodeField({ v, set }) {
  const o = v.overlay || {};
  const on = o.on === true || !!o.url;
  const put = (k, x) => set("overlay", { ...DEF, ...o, on: true, [k]: x });
  const logoOn = typeof o.url === "string" && (o.url !== "" || o.logo === true);
  return (
    <div className="space-y-3" data-testid="transcode-field">
      <div className="flex items-center gap-2">
        <Toggle testid="transcode-enabled" checked={on} label="Transcode this channel in Go" onChange={(x) => set("overlay", x ? { ...DEF, ...o, on: true } : {})} />
        <span className="rounded-full border border-amber-400/40 bg-amber-400/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-amber-300" data-testid="transcode-beta-badge">Beta</span>
      </div>
      {on ? (
        <div className="space-y-3">
          <div className="grid grid-cols-3 gap-2">
            <Pick label="Resolution" testid="transcode-res" value={o.res || "auto"} onChange={(x) => put("res", x)} options={RES} />
            <Pick label="Quality / bitrate" testid="transcode-quality" value={o.quality || "normal"} onChange={(x) => put("quality", x)} options={QUALITY} />
            <Pick label="Frames per second" testid="transcode-fps" value={String(o.fps || 0)} onChange={(x) => put("fps", Number(x))} options={FPS} />
          </div>
          <Toggle testid="overlay-enabled" checked={logoOn} label="Add a logo on the picture"
            onChange={(x) => set("overlay", { ...DEF, ...o, on: true, url: x ? o.url || v.logo || "" : "", logo: x })} />
          {logoOn ? <LogoFields o={o} put={put} logo={v.logo} /> : null}
          {v.id ? <TranscodeState id={v.id} /> : null}
        </div>
      ) : null}
    </div>
  );
}
