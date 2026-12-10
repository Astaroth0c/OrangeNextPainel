import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, GripVertical } from "lucide-react";
import { api } from "../api";
import { Button, Modal, cx, useToast } from "../ui";

// Categories > Reorder: drag and drop like XC VM; apps, playlists, MAG and Enigma2 list the categories in this order
export function CategoryOrder({ kind, label, open, onClose, onSaved }) {
  const toast = useToast();
  const [list, setList] = useState(null);
  const [drag, setDrag] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setList(null);
    api("/admin/categories", { query: { kind, per_page: 5000 } }).then((d) => setList(d.rows || [])).catch((e) => toast(e.message, "err"));
  }, [open, kind, toast]);
  const move = (from, to) => { if (to < 0 || to >= list.length) return; const a = [...list]; const [x] = a.splice(from, 1); a.splice(to, 0, x); setList(a); };
  const save = () => {
    setBusy(true);
    api("/admin/categories/order", { method: "POST", body: { kind, ids: list.map((c) => c.id) } })
      .then(() => { toast("Category order saved"); onSaved(); onClose(); })
      .catch((e) => toast(e.message, "err"))
      .finally(() => setBusy(false));
  };
  return (
    <Modal open={open} onClose={onClose} title={`Category order · ${label}`} testid="category-order-modal"
      footer={<><Button onClick={onClose} data-testid="category-order-cancel-btn">Cancelar</Button><Button variant="primary" loading={busy} disabled={!list?.length} onClick={save} data-testid="category-order-save-btn">Salvar ordem</Button></>}>
      <p className="text-[11px] text-slate-500 mb-2">Arraste ou use as setas. Apps, playlists, MAG e Enigma2 mostram as categorias nesta ordem.</p>
      {!list ? <p className="text-xs text-slate-500 p-4" data-testid="category-order-loading">Carregando…</p> : (
        <div className="max-h-[60vh] overflow-y-auto overscroll-contain rounded border border-white/10" data-testid="category-order-list">
          {list.map((c, i) => (
            <div key={c.id} draggable onDragStart={() => setDrag(i)} onDragOver={(e) => e.preventDefault()} onDrop={() => { if (drag !== null) move(drag, i); setDrag(null); }} onDragEnd={() => setDrag(null)}
              className={cx("flex items-center gap-1.5 pl-1 pr-2 h-10 border-b border-white/5 text-[13px] text-slate-200 hover:bg-white/5", drag === i && "opacity-40")} data-testid={`category-order-${c.id}`}>
              <GripVertical className="w-4 h-4 text-slate-600 cursor-grab shrink-0" />
              <span className="font-mono text-[10px] text-slate-600 w-8 text-right shrink-0" data-testid={`category-order-pos-${c.id}`}>{i + 1}</span>
              <span className="flex-1 min-w-0 truncate">{c.name}</span>
              {c.is_adult && <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300">18+</span>}
              <button type="button" disabled={i === 0} onClick={() => move(i, i - 1)} className="h-8 w-8 inline-flex items-center justify-center rounded text-slate-400 hover:bg-white/10 disabled:opacity-25" data-testid={`category-order-up-${c.id}`}><ChevronUp className="w-4 h-4" /></button>
              <button type="button" disabled={i === list.length - 1} onClick={() => move(i, i + 1)} className="h-8 w-8 inline-flex items-center justify-center rounded text-slate-400 hover:bg-white/10 disabled:opacity-25" data-testid={`category-order-down-${c.id}`}><ChevronDown className="w-4 h-4" /></button>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
