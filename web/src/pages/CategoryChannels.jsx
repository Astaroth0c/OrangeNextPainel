import { useEffect, useMemo, useState } from "react";
import { ArrowDownAZ, ChevronDown, ChevronUp, ChevronsDown, ChevronsUp, GripVertical, RotateCcw, Search } from "lucide-react";
import { api } from "../api";
import { Button, Go, Input, cx } from "../ui";

// Categories > edit (live): the order of its channels for the clients (apps, playlists, MAG, Enigma2). The list is
// saved with the category (value = ordered ids, undefined = unchanged)
export function CategoryChannels({ id, value, onChange }) {
  const [base, setBase] = useState(null);
  const [mode, setMode] = useState("manual");
  const [drag, setDrag] = useState(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    setBase(null);
    api(`/admin/categories/${id}/channels`).then(setBase).catch(() => setBase([]));
    api("/admin/settings").then((s) => setMode(s.channel_order || "manual")).catch(() => {});
  }, [id]);
  const list = useMemo(() => {
    if (!base || !value) return base;
    const by = new Map(base.map((c) => [c.id, c]));
    return [...value.map((i) => by.get(i)).filter(Boolean), ...base.filter((c) => !value.includes(c.id))];
  }, [base, value]);
  if (!list) return <p className="text-xs text-slate-500" data-testid="category-channels-loading">Carregando os canais…</p>;
  if (!list.length) return <p className="text-xs text-slate-500" data-testid="category-channels-empty">Nenhum canal nesta categoria ainda.</p>;
  const put = (a) => onChange(a.map((c) => c.id));
  const move = (from, to) => { if (to < 0 || to >= list.length || from === to) return; const a = [...list]; const [x] = a.splice(from, 1); a.splice(to, 0, x); put(a); };
  const az = () => put([...list].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })));
  const f = q.trim().toLowerCase();
  const btn = "h-7 w-7 inline-flex items-center justify-center rounded text-slate-400 hover:bg-white/10 hover:text-slate-100 disabled:opacity-25 transition-colors";
  return (
    <div className="space-y-2" data-testid="category-channels">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[160px]">
          <Search className="w-3.5 h-3.5 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <Input className="pl-8 text-xs" value={q} placeholder="Encontrar um canal na lista" onChange={(e) => setQ(e.target.value)} data-testid="category-channels-search-input" />
        </div>
        <Button icon={ArrowDownAZ} onClick={az} data-testid="category-channels-az-btn">A → Z</Button>
        <Button icon={RotateCcw} onClick={() => onChange(undefined)} disabled={!value} data-testid="category-channels-reset-btn">Desfazer alterações</Button>
      </div>
      {mode === "bouquet" && (
        <div className="text-[11px] rounded-md border border-amber-400/30 bg-amber-500/10 text-amber-200 px-2.5 py-1.5" data-testid="category-channels-bouquet-note">
          Os apps seguem por ora a ordem dos bouquets: esta ordem é aplicada uma vez <Go to="/settings?tab=playlists" testid="category-channels-settings-link" className="underline">Ordem dos canais nos apps</Go> is set to “Category order, then channel order”.
        </div>
      )}
      <div className="max-h-[50vh] overflow-y-auto overscroll-contain rounded-md border border-white/10" data-testid="category-channels-list">
        {list.map((c, i) => (!f || c.name.toLowerCase().includes(f)) && (
          <div key={c.id} draggable onDragStart={() => setDrag(i)} onDragOver={(e) => e.preventDefault()} onDrop={() => { if (drag !== null) move(drag, i); setDrag(null); }} onDragEnd={() => setDrag(null)}
            className={cx("flex items-center gap-1.5 pl-1 pr-1.5 h-10 border-b border-white/5 last:border-0 text-[13px] text-slate-200 hover:bg-white/5 transition-colors", drag === i && "opacity-40")}
            data-testid={`category-channel-${c.id}`}>
            <GripVertical className="w-4 h-4 text-slate-600 cursor-grab shrink-0" />
            <span className="font-mono text-[10px] text-slate-500 w-8 text-right shrink-0" data-testid={`category-channel-pos-${c.id}`}>{i + 1}</span>
            {c.logo ? <img src={c.logo} alt="" className="w-6 h-6 object-contain rounded bg-black/30 shrink-0" loading="lazy" onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} /> : <span className="w-6 h-6 shrink-0" />}
            <span className={cx("flex-1 min-w-0 truncate", !c.enabled && "text-slate-500 line-through")} title={c.enabled ? c.name : `${c.name} (disabled)`}>{c.name}</span>
            <button type="button" title="Para o topo" disabled={i === 0} onClick={() => move(i, 0)} className={btn} data-testid={`category-channel-top-${c.id}`}><ChevronsUp className="w-4 h-4" /></button>
            <button type="button" title="Para cima" disabled={i === 0} onClick={() => move(i, i - 1)} className={btn} data-testid={`category-channel-up-${c.id}`}><ChevronUp className="w-4 h-4" /></button>
            <button type="button" title="Para baixo" disabled={i === list.length - 1} onClick={() => move(i, i + 1)} className={btn} data-testid={`category-channel-down-${c.id}`}><ChevronDown className="w-4 h-4" /></button>
            <button type="button" title="Para o fim" disabled={i === list.length - 1} onClick={() => move(i, list.length - 1)} className={btn} data-testid={`category-channel-bottom-${c.id}`}><ChevronsDown className="w-4 h-4" /></button>
          </div>
        ))}
      </div>
      <p className="text-[11px] text-slate-500" data-testid="category-channels-hint">
        {list.length} channel{list.length > 1 ? "s" : ""}. Drag or use the arrows, then Save: apps, playlists, MAG and Enigma2 show them in this order. A channel added later goes at the end.
        {value ? <span className="text-amber-300" data-testid="category-channels-changed"> · order changed, saved with the category</span> : null}
      </p>
    </div>
  );
}
