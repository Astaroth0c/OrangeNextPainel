import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Copy, Maximize2, MonitorPlay } from "lucide-react";
import { api } from "../api";
import { Button, IconBtn, Modal, useCopy } from "../ui";

const NATIVE = ["mp4", "m4v", "webm", "mov", "mkv"];

function Player({ src, format, onError, onInfo }) {
  const ref = useRef(null);
  useEffect(() => {
    const v = ref.current;
    let hls = null, mts = null, gone = false;
    const info = (t) => onInfo && onInfo(t);
    if (format === "m3u8") {
      import("hls.js").then(({ default: Hls }) => {
        if (gone) return;
        if (!Hls.isSupported()) { v.src = src; return; }
        hls = new Hls({ lowLatencyMode: false });
        hls.on(Hls.Events.ERROR, (_, d) => d.fatal && onError(d.response?.code ? `The server answered ${d.response.code}.` : `Playback failed (${d.details}).`));
        hls.on(Hls.Events.LEVEL_LOADED, () => {
          const l = hls.levels?.[hls.currentLevel || 0];
          if (l?.width) info(`${l.width}x${l.height} · ${Math.round((l.bitrate || 0) / 1000)} kbps`);
        });
        hls.loadSource(src);
        hls.attachMedia(v);
      });
    } else if (format === "ts") {
      // live .ts (the most common IPTV format): mpegts.js, loaded on demand
      import("mpegts.js").then(({ default: mpegts }) => {
        if (gone) return;
        if (!mpegts.getFeatureList().mseLivePlayback) { v.src = src; return; }
        mts = mpegts.createPlayer({ type: "mpegts", isLive: true, url: src });
        mts.attachMediaElement(v);
        mts.on(mpegts.Events.ERROR, (t, d) => onError(t === "NetworkError" ? "Source unreachable or offline." : `Playback failed (${d || t}).`));
        mts.load();
        mts.play();
      });
    } else {
      v.src = src;
    }
    return () => { gone = true; try { hls && hls.destroy(); } catch (e) {} try { mts && mts.destroy(); } catch (e) {} v.removeAttribute("src"); v.load(); };
  }, [src, format, onError, onInfo]);
  return <video ref={ref} controls autoPlay playsInline className="w-full aspect-video bg-black rounded-md" data-testid="preview-video"
    onError={() => format !== "m3u8" && format !== "ts" && onError(NATIVE.includes(format) ? "The browser could not play this file." : `Browsers cannot play .${format} files: open the link in VLC.`)} />;
}

function PreviewModal({ kind, id, name, onClose, neighbors }) {
  const [p, setP] = useState(null);
  const [err, setErr] = useState("");
  const [info, setInfo] = useState("");
  const [cur, setCur] = useState(0);
  const copyText = useCopy();
  useEffect(() => {
    setErr(""); setInfo("");
    api("/admin/preview", { method: "POST", body: { kind, id } }).then((x) => { setP(x); setCur(0); }).catch((e) => setErr(e.message));
  }, [kind, id]);
  const copy = () => copyText(p.url, "Link copied");
  const nb = neighbors || [];
  const curItem = nb.length ? nb[cur % nb.length] : null;
  const zap = (d) => {
    if (!nb.length) return;
    const i = (cur + d + nb.length) % nb.length;
    setCur(i);
    setErr(""); setInfo("");
    api("/admin/preview", { method: "POST", body: { kind, id: nb[i].id } }).then((x) => setP(x)).catch((e) => setErr(e.message));
  };
  return (
    <Modal open onClose={onClose} wide testid="preview-modal" title={`Preview · ${p?.name || name || ""}`}
      footer={<>
        {nb.length > 1 && <Button icon={ChevronLeft} onClick={() => zap(-1)} data-testid="preview-prev" title="Canal anterior">Anterior</Button>}
        {nb.length > 1 && <Button icon={ChevronRight} onClick={() => zap(1)} data-testid="preview-next" title="Próximo canal">Próximo</Button>}
        {p && <Button icon={Copy} onClick={copy} data-testid="preview-copy-link">Copiar link (VLC)</Button>}
        <Button onClick={onClose} data-testid="preview-close">Fechar</Button>
      </>}>
      {p && <div className="relative group">
        <Player src={p.url} format={p.format} onError={setErr} onInfo={setInfo} />
        <button onClick={() => { const v = document.querySelector("[data-testid='preview-video']"); v && (document.fullscreenElement ? document.exitFullscreen() : v.requestFullscreen()); }}
          className="absolute top-2 right-2 p-1.5 rounded-md bg-black/60 text-slate-200 opacity-0 group-hover:opacity-100 transition"
          title="Tela cheia" data-testid="preview-fullscreen"><Maximize2 className="w-4 h-4" /></button>
      </div>}
      {!p && !err && <div className="aspect-video grid place-items-center text-slate-500 text-sm">Carregando…</div>}
      {err && <div className="mt-3 text-sm text-amber-300" data-testid="preview-error">{err}</div>}
      {info && <div className="mt-1 text-[11px] text-slate-400" data-testid="preview-info">{info}</div>}
      {p && <input readOnly value={p.url} onFocus={(e) => e.target.select()} aria-label="Link de pré-visualização"
        className="w-full mt-1 bg-black/30 border border-white/10 rounded-md px-2.5 py-1.5 font-mono text-[11px] text-slate-300" data-testid="preview-link-input" />}
      <div className="mt-2 text-[11px] text-slate-500">Toca pelo endereço de streaming do painel; o link vale 2 horas e não conta como conexão da linha.</div>
    </Modal>
  );
}

export function PreviewBtn({ kind, r, neighbors }) {
  const [open, setOpen] = useState(false);
  return <>
    <IconBtn icon={MonitorPlay} title="Pré-visualização rápida" data-testid={`preview-${kind}-${r.id}`} onClick={() => setOpen(true)} />
    {open && <PreviewModal kind={kind} id={r.id} name={r.name || r.title} onClose={() => setOpen(false)} neighbors={neighbors} />}
  </>;
}
