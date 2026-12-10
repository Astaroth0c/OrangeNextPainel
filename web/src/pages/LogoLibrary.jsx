import { useEffect, useRef, useState } from "react";
import { Trash2, Upload } from "lucide-react";
import { api } from "../api";
import { Button, cx, IconBtn, useToast } from "../ui";

const MAX = 4 * 1024 * 1024;

const readB64 = (file) => new Promise((ok, fail) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result).split(",")[1] || "");
  r.onerror = () => fail(new Error("The file could not be read"));
  r.readAsDataURL(file);
});

/* Transcode > logo library: upload once (PNG, JPEG, GIF), reuse on any channel; a logo in use cannot be deleted */
export function LogoLibrary({ value, onPick }) {
  const toast = useToast();
  const [list, setList] = useState(null);
  const [busy, setBusy] = useState(false);
  const file = useRef(null);
  const load = () => api("/admin/transcode_logos").then(setList).catch((e) => { setList([]); toast(e.message, "err"); });
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const upload = async (f) => {
    if (!f) return;
    if (f.size > MAX) { toast("The logo must be 4 MB or less", "err"); return; }
    setBusy(true);
    try {
      const r = await api("/admin/transcode_logos", { method: "POST", body: { name: f.name, data: await readB64(f) } });
      await load();
      onPick(r.id);
      toast("Logo added to the library");
    } catch (e) { toast(e.message, "err"); }
    setBusy(false);
    if (file.current) file.current.value = "";
  };
  const del = async (l) => {
    try { await api(`/admin/transcode_logos/${l.id}`, { method: "DELETE" }); if (value === l.id) onPick(0); await load(); toast("Logo deleted"); } catch (e) { toast(e.message, "err"); }
  };
  return (
    <div className="space-y-2" data-testid="logo-library">
      <div className="flex flex-wrap gap-2">
        {(list || []).map((l) => (
          <div key={l.id} className={cx("relative w-28 rounded-md border p-1.5 transition-colors", value === l.id ? "border-orange-400 bg-orange-500/10" : "border-slate-700/70 hover:border-slate-500")}>
            <button type="button" className="block w-full" onClick={() => onPick(l.id)} title={`${l.name} · ${l.width}×${l.height}`} data-testid={`logo-pick-${l.id}`}>
              <div className="h-14 rounded bg-[repeating-conic-gradient(#334155_0%_25%,#1e293b_0%_50%)] bg-[length:12px_12px] flex items-center justify-center overflow-hidden">
                <img src={`/api/logo_lib/${l.sha256}`} alt={l.name} className="max-h-12 max-w-full object-contain" />
              </div>
              <div className="mt-1 truncate text-[10px] text-slate-400">{l.name}</div>
              <div className="text-[10px] text-slate-500">{l.used ? `${l.used} channel${l.used > 1 ? "s" : ""}` : "unused"}</div>
            </button>
            <IconBtn type="button" icon={Trash2} tone="danger" title={l.used ? "Used by a channel: remove it there first" : "Delete"} disabled={l.used > 0}
              className="absolute right-1 top-1 bg-black/50 disabled:opacity-30" onClick={() => del(l)} data-testid={`logo-delete-${l.id}`} />
          </div>
        ))}
        {list && !list.length ? <p className="text-[11px] text-slate-500 py-2" data-testid="logo-library-empty">Nenhum logo ainda: envie um.</p> : null}
      </div>
      <input ref={file} type="file" accept="image/png,image/jpeg,image/gif" className="hidden" onChange={(e) => upload(e.target.files?.[0])} data-testid="logo-upload-input" />
      <Button type="button" onClick={() => file.current?.click()} loading={busy} data-testid="logo-upload-btn"><Upload className="w-3.5 h-3.5" /> Enviar um logo</Button>
      <p className="text-[10px] text-slate-500">PNG com transparência fica melhor · no máximo 4 MB</p>
    </div>
  );
}
