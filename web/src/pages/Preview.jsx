import { useEffect, useRef, useState } from "react";
import { Copy, MonitorPlay } from "lucide-react";
import { api } from "../api";
import { Button, IconBtn, Modal, useCopy } from "../ui";

const NATIVE = ["mp4", "m4v", "webm", "mov", "mkv"];

function Player({ src, format, onError }) {
  const ref = useRef(null);
  useEffect(() => {
    const v = ref.current;
    let hls = null;
    let gone = false;
    if (format === "m3u8") {
      import("hls.js").then(({ default: Hls }) => {
        if (gone) return;
        if (!Hls.isSupported()) { v.src = src; return; }
        hls = new Hls({ lowLatencyMode: false });
        hls.on(Hls.Events.ERROR, (_, d) => d.fatal && onError(d.response?.code ? `The server answered ${d.response.code}.` : `Playback failed (${d.details}).`));
        hls.loadSource(src);
        hls.attachMedia(v);
      });
    } else {
      v.src = src;
    }
    return () => { gone = true; if (hls) hls.destroy(); v.removeAttribute("src"); v.load(); };
  }, [src, format, onError]);
  return <video ref={ref} controls autoPlay playsInline className="w-full aspect-video bg-black rounded-md" data-testid="preview-video"
    onError={() => format !== "m3u8" && onError(NATIVE.includes(format) ? "The browser could not play this file." : `Browsers cannot play .${format} files: open the link in VLC.`)} />;
}

function PreviewModal({ kind, id, name, onClose }) {
  const [p, setP] = useState(null);
  const [err, setErr] = useState("");
  const copyText = useCopy();
  useEffect(() => {
    api("/admin/preview", { method: "POST", body: { kind, id } }).then(setP).catch((e) => setErr(e.message));
  }, [kind, id]);
  const copy = () => copyText(p.url, "Link copied");
  return (
    <Modal open onClose={onClose} wide testid="preview-modal" title={`Preview · ${p?.name || name || ""}`}
      footer={<>{p && <Button icon={Copy} onClick={copy} data-testid="preview-copy-link">Copiar link (VLC)</Button>}<Button onClick={onClose} data-testid="preview-close">Fechar</Button></>}>
      {p && <Player src={p.url} format={p.format} onError={setErr} />}
      {!p && !err && <div className="aspect-video grid place-items-center text-slate-500 text-sm">Carregando…</div>}
      {err && <div className="mt-3 text-sm text-amber-300" data-testid="preview-error">{err}</div>}
      {p && <input readOnly value={p.url} onFocus={(e) => e.target.select()} aria-label="Link de pré-visualização"
        className="w-full mt-1 bg-black/30 border border-white/10 rounded-md px-2.5 py-1.5 font-mono text-[11px] text-slate-300" data-testid="preview-link-input" />}
      <div className="mt-2 text-[11px] text-slate-500">Toca pelo endereço de streaming do painel; o link vale 2 horas e não conta como conexão da linha.</div>
    </Modal>
  );
}

export function PreviewBtn({ kind, r }) {
  const [open, setOpen] = useState(false);
  return <>
    <IconBtn icon={MonitorPlay} title="Pré-visualização rápida" data-testid={`preview-${kind}-${r.id}`} onClick={() => setOpen(true)} />
    {open && <PreviewModal kind={kind} id={r.id} name={r.name || r.title} onClose={() => setOpen(false)} />}
  </>;
}
