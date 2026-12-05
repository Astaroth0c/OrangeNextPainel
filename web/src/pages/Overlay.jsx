import { useEffect, useState } from "react";
import { api } from "../api";
import { Button, Input, Select, Toggle } from "../ui";

const POS = [["tr", "Top right"], ["tl", "Top left"], ["br", "Bottom right"], ["bl", "Bottom left"]];
const STATE = {
  on: ["On the picture", "text-emerald-300"], starting: ["Starting (waits for the next keyframe)", "text-sky-300"],
  paused: ["Paused", "text-amber-300"], error: ["Error", "text-rose-300"], off: ["Off", "text-rose-300"],
};

/* live state of the logo on the server that plays the channel */
function OverlayState({ id }) {
  const [st, setSt] = useState(null);
  useEffect(() => {
    if (!id) return undefined;
    const get = () => api("/admin/stream_status").then((m) => setSt(m[id]?.logo || null)).catch(() => {});
    get();
    const t = setInterval(get, 3000);
    return () => clearInterval(t);
  }, [id]);
  if (!st) return <p className="text-[11px] text-slate-500" data-testid="overlay-state">Not running now: the logo starts with the channel.</p>;
  const [label, tone] = STATE[st.state] || [st.state, "text-slate-300"];
  const nums = st.state === "on" ? [st.width && `${st.width}×${st.height}`, st.fps && `${st.fps} fps`, typeof st.cores === "number" && `${st.cores} CPU cores`, st.kbps && `${st.kbps} kb/s`].filter(Boolean) : [];
  return (
    <p className="text-[11px]" data-testid="overlay-state">
      <span className={`font-medium ${tone}`}>{label}</span>
      {nums.length ? <span className="font-mono text-slate-400"> · {nums.join(" · ")}</span> : null}
      {st.message ? <span className="text-slate-400"> · {st.message}</span> : null}
    </p>
  );
}

/* Map > Logo on the picture: drawn by the engine (pure Go, no ffmpeg) on what the viewers receive */
export function OverlayField({ v, set }) {
  const o = v.overlay || {};
  const on = typeof o.url === "string";
  const put = (k, x) => set("overlay", { pos: "tr", size: 10, opacity: 85, ...o, [k]: x });
  return (
    <div className="space-y-2.5" data-testid="overlay-field">
      <Toggle testid="overlay-enabled" checked={on} label="Draw a logo on the picture (beta)"
        onChange={(x) => set("overlay", x ? { pos: "tr", size: 10, opacity: 85, ...o, url: o.url || v.logo || "" } : {})} />
      {on ? (
        <div className="space-y-2.5">
          <div className="flex gap-2">
            <Input data-testid="overlay-url" value={o.url ?? ""} placeholder="https://…/logo.png (PNG with transparency)" onChange={(e) => put("url", e.target.value)} />
            {v.logo && v.logo !== o.url ? <Button onClick={() => put("url", v.logo)} data-testid="overlay-use-channel-logo">Use the channel logo</Button> : null}
          </div>
          <div className="grid grid-cols-3 gap-2">
            <label className="text-[11px] text-slate-400 space-y-1">
              <span>Position</span>
              <Select data-testid="overlay-pos" value={o.pos || "tr"} onChange={(e) => put("pos", e.target.value)} options={POS.map(([value, label]) => ({ value, label }))} />
            </label>
            <label className="text-[11px] text-slate-400 space-y-1">
              <span>Height (% of the picture)</span>
              <Input data-testid="overlay-size" type="number" min={3} max={30} value={o.size ?? 10} onChange={(e) => put("size", Number(e.target.value))} />
            </label>
            <label className="text-[11px] text-slate-400 space-y-1">
              <span>Opacity (%)</span>
              <Input data-testid="overlay-opacity" type="number" min={10} max={100} value={o.opacity ?? 85} onChange={(e) => put("opacity", Number(e.target.value))} />
            </label>
          </div>
          {v.id ? <OverlayState id={v.id} /> : null}
        </div>
      ) : null}
    </div>
  );
}
