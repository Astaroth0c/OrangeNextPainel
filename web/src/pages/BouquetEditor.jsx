import { useEffect, useMemo, useState } from "react";
import { ArrowDownAZ, Check, ChevronDown, ChevronRight, ChevronUp, Clapperboard, Film, FolderTree, GripVertical, ListPlus, Loader2, Plus, RefreshCw, Search, Trash2, Tv, X } from "lucide-react";
import { api } from "../api";
import { Button, Input, Modal, cx, useToast } from "../ui";

export const BQ_KINDS = [["live", "Live TV", Tv], ["movie", "Filmes", Film], ["series", "Séries", Clapperboard]];
export const BQ_IDS = { live: "live_ids", movie: "movie_ids", series: "series_ids" };
export const BQ_CATS = { live: "live_cats", movie: "movie_cats", series: "series_cats" };
const STEP = 150;
const norm = (s) => (s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

function useContent() {
  const [items, setItems] = useState({});
  useEffect(() => {
    BQ_KINDS.forEach(([k]) => api(`/admin/content/${k}`).then((d) => setItems((x) => ({ ...x, [k]: d }))).catch(() => setItems((x) => ({ ...x, [k]: [] }))));
  }, []);
  return items;
}

// an item with extra categories is listed under each of them too
function groupByCat(list) {
  const g = new Map();
  const put = (id, name, i) => {
    const key = id ?? "none";
    if (!g.has(key)) g.set(key, { key, id: id ?? null, name: name || "Uncategorized", items: [] });
    g.get(key).items.push(i);
  };
  list.forEach((i) => { put(i.cat, i.category, i); (i.more || []).forEach((c) => put(c.id, c.name, i)); });
  return [...g.values()];
}

// the whole editor: type tabs, then "add" pane and "in bouquet" pane (side by side on desktop, switchable on mobile)
export function BouquetContent({ value, set }) {
  const items = useContent();
  const [kind, setKind] = useState("live");
  const [pane, setPane] = useState("add");
  const list = items[kind];
  const ids = value[BQ_IDS[kind]] || [];
  const cats = value[BQ_CATS[kind]] || [];
  const inSet = useMemo(() => new Set(ids), [ids]);
  const by = useMemo(() => Object.fromEntries((list || []).map((i) => [i.id, i])), [list]);
  const shownCount = ids.filter((id) => by[id]).length;
  const ops = {
    add: (xs) => set(BQ_IDS[kind], [...ids, ...xs.filter((x) => !inSet.has(x))]),
    remove: (xs) => { const r = new Set(xs); set(BQ_IDS[kind], ids.filter((x) => !r.has(x))); },
    follow: (c, on) => c != null && set(BQ_CATS[kind], on ? [...new Set([...cats, c])] : cats.filter((x) => x !== c)),
    followAll: (cs) => set(BQ_CATS[kind], [...new Set([...cats, ...cs.filter((c) => c != null)])]),
    setIds: (n) => set(BQ_IDS[kind], n),
  };
  return (
    <div className="space-y-3" data-testid="bouquet-editor">
      <KindTabs kind={kind} setKind={setKind} value={value} items={items} />
      <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-side border border-white/10 lg:hidden">
        <PaneBtn on={pane === "add"} onClick={() => setPane("add")} testid="bouquet-pane-add" icon={Plus}>Adicionar conteúdo</PaneBtn>
        <PaneBtn on={pane === "in"} onClick={() => setPane("in")} testid="bouquet-pane-in" icon={ListPlus}>In bouquet · {list ? shownCount : "…"}</PaneBtn>
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div className={cx("min-w-0", pane !== "add" && "hidden lg:block")}><Browse key={kind} kind={kind} list={list} inSet={inSet} cats={cats} ops={ops} /></div>
        <div className={cx("min-w-0", pane !== "in" && "hidden lg:block")}><InBouquet key={kind} kind={kind} list={list} ids={ids} by={by} cats={cats} ops={ops} /></div>
      </div>
    </div>
  );
}

function PaneBtn({ on, onClick, testid, icon: Icon, children }) {
  return (
    <button type="button" onClick={onClick} data-testid={testid}
      className={cx("h-9 rounded-md text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors", on ? "bg-orange-600 text-white" : "text-slate-400")}>
      <Icon className="w-3.5 h-3.5" />{children}
    </button>
  );
}

function KindTabs({ kind, setKind, value, items }) {
  return (
    <div className="grid grid-cols-3 gap-2" data-testid="bouquet-kind-tabs">
      {BQ_KINDS.map(([k, label, Icon]) => {
        const n = (value[BQ_IDS[k]] || []).length;
        return (
          <button type="button" key={k} onClick={() => setKind(k)} data-testid={`bouquet-tab-${k}`}
            className={cx("rounded-lg border px-3 py-2 text-left transition-colors", kind === k ? "border-orange-500/60 bg-orange-600/15" : "border-white/10 bg-side hover:border-white/20")}>
            <div className={cx("flex items-center gap-1.5 text-xs font-semibold", kind === k ? "text-orange-200" : "text-slate-300")}><Icon className="w-3.5 h-3.5" />{label}</div>
            <div className="mt-0.5 font-mono text-[11px] text-slate-500" data-testid={`bouquet-count-${k}`}>
              <span className={n ? "text-slate-200" : ""}>{n}</span> / {items[k] ? items[k].length : "…"}
            </div>
          </button>
        );
      })}
    </div>
  );
}

function Pane({ title, right, children, testid }) {
  return (
    <div className="min-w-0 rounded-lg border border-white/10 bg-side flex flex-col h-[62dvh] lg:h-[56vh]" data-testid={testid}>
      <div className="px-3 py-2 border-b border-white/10 space-y-2">
        <div className="flex items-center gap-2 min-h-8"><h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400 flex-1">{title}</h4>{right}</div>
      </div>
      {children}
    </div>
  );
}

function SearchBox({ q, setQ, placeholder, testid }) {
  return (
    <div className="relative px-3 py-2 border-b border-white/10">
      <Search className="w-3.5 h-3.5 absolute left-[22px] top-[19px] text-slate-500" />
      <Input data-testid={testid} value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} className="pl-8 h-9" />
      {q && <button type="button" onClick={() => setQ("")} className="absolute right-5 top-[17px] p-1 text-slate-500 hover:text-slate-200" data-testid={`${testid}-clear`}><X className="w-3.5 h-3.5" /></button>}
    </div>
  );
}

const Loading = () => <div className="flex-1 flex items-center justify-center text-xs text-slate-500 gap-2"><Loader2 className="w-4 h-4 animate-spin" />Carregando…</div>;

function Browse({ kind, list, inSet, cats, ops }) {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(null);
  const groups = useMemo(() => groupByCat(list || []), [list]);
  const hits = useMemo(() => (q.trim() ? (list || []).filter((i) => norm(i.name).includes(norm(q.trim()))) : null), [list, q]);
  const all = list && list.length > 0 && list.every((i) => inSet.has(i.id));
  const addAll = () => { ops.add(list.map((i) => i.id)); ops.followAll(groups.map((g) => g.id)); };
  return (
    <Pane testid="bouquet-browse" title="Adicionar conteúdo"
      right={list && list.length > 0 && !all && <Button icon={Plus} onClick={addAll} data-testid="bouquet-add-everything-btn">Add all {list.length}</Button>}>
      <SearchBox q={q} setQ={setQ} placeholder="Buscar pelo nome…" testid="bouquet-search-input" />
      {!list ? <Loading /> : (
        <div className="flex-1 overflow-y-auto overscroll-contain">
          {list.length === 0 && <p className="text-xs text-slate-500 p-4">Nenhum conteúdo deste tipo ainda.</p>}
          {hits ? <Items kind={kind} items={hits} inSet={inSet} ops={ops} showCat empty={`Nothing matches "${q}".`} />
            : groups.map((g) => <CatRow key={g.key} g={g} kind={kind} inSet={inSet} followed={cats.includes(g.id)} open={open === g.key} toggle={() => setOpen(open === g.key ? null : g.key)} ops={ops} />)}
        </div>
      )}
      <p className="px-3 py-2 border-t border-white/10 text-[11px] text-slate-500 flex items-center gap-1.5"><RefreshCw className="w-3 h-3 text-emerald-400 shrink-0" />Uma categoria inteira adicionada = o conteúdo novo dela entra automaticamente</p>
    </Pane>
  );
}

function CatRow({ g, kind, inSet, followed, open, toggle, ops }) {
  const ids = g.items.map((i) => i.id);
  const have = ids.reduce((n, id) => n + (inSet.has(id) ? 1 : 0), 0);
  const all = have === ids.length;
  const t = `${kind}-${g.key}`;
  return (
    <div className="border-b border-white/5" data-testid={`bouquet-cat-${t}`}>
      <div className="flex items-center gap-2 pl-1 pr-2">
        <button type="button" onClick={toggle} className="flex-1 min-w-0 flex items-center gap-2 text-left h-11 sm:h-10 px-1" data-testid={`bouquet-cat-open-${t}`}>
          <ChevronRight className={cx("w-4 h-4 shrink-0 text-slate-500 transition-transform", open && "rotate-90")} />
          <span className="truncate text-[13px] text-slate-200">{g.name}</span>
          {followed && <span title="O conteúdo novo desta categoria entra automaticamente" className="shrink-0 inline-flex items-center gap-1 text-[10px] text-emerald-300" data-testid={`bouquet-cat-auto-${t}`}><RefreshCw className="w-3 h-3" />auto</span>}
          <span className={cx("ml-auto shrink-0 font-mono text-[11px]", all ? "text-emerald-300" : have ? "text-amber-300" : "text-slate-500")} data-testid={`bouquet-cat-count-${t}`}>{have}/{ids.length}</span>
        </button>
        {all ? <Button icon={X} variant="danger" className="w-24" onClick={() => { ops.remove(ids); ops.follow(g.id, false); }} data-testid={`bouquet-cat-remove-${t}`}>Remover</Button>
          : <Button icon={Plus} variant="primary" className="w-24" onClick={() => { ops.add(ids); ops.follow(g.id, true); }} data-testid={`bouquet-cat-add-${t}`}>{have ? `Add ${ids.length - have}` : "Add all"}</Button>}
      </div>
      {open && <div className="pb-1 bg-black/20"><Items kind={kind} items={g.items} inSet={inSet} ops={ops} /></div>}
    </div>
  );
}

function Items({ kind, items, inSet, ops, showCat, empty }) {
  const [n, setN] = useState(STEP);
  if (!items.length) return <p className="text-xs text-slate-500 p-4">{empty}</p>;
  return (
    <>
      {items.slice(0, n).map((i) => {
        const on = inSet.has(i.id);
        return (
          <button type="button" key={i.id} onClick={() => (on ? ops.remove([i.id]) : ops.add([i.id]))} data-testid={`bouquet-item-${kind}-${i.id}`}
            className="w-full flex items-center gap-3 px-3 h-11 sm:h-9 text-left hover:bg-white/5 transition-colors">
            <span className={cx("w-5 h-5 shrink-0 rounded-full inline-flex items-center justify-center border transition-colors", on ? "bg-emerald-500 border-emerald-500 text-white" : "border-slate-600 text-slate-500")}>
              {on ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
            </span>
            <span className={cx("flex-1 truncate text-[13px]", on ? "text-slate-100" : "text-slate-300")}>{i.name}</span>
            {showCat && <span className="shrink-0 max-w-[40%] truncate text-[10px] text-slate-500">{i.category}</span>}
          </button>
        );
      })}
      {items.length > n && <button type="button" onClick={() => setN(n + STEP * 4)} className="w-full h-10 text-xs text-orange-300 hover:bg-white/5" data-testid="bouquet-browse-more-btn">Show more ({items.length - n} left)</button>}
    </>
  );
}

function InBouquet({ kind, list, ids, by, cats, ops }) {
  const [q, setQ] = useState("");
  const [n, setN] = useState(STEP);
  const [drag, setDrag] = useState(null);
  const [sure, setSure] = useState(false);
  const all = useMemo(() => ids.filter((id) => by[id]), [ids, by]);
  const shown = q.trim() ? all.filter((id) => norm(by[id].name).includes(norm(q.trim()))) : all;
  const canMove = !q.trim();
  const move = (from, to) => { if (to < 0 || to >= all.length) return; const a = [...all]; const [x] = a.splice(from, 1); a.splice(to, 0, x); ops.setIds(a); };
  const sortBy = (fs) => ops.setIds([...all].sort((a, b) => fs.reduce((r, f) => r || f(by[a]).localeCompare(f(by[b])), 0)));
  const catName = (c) => (list || []).find((i) => i.cat === c)?.category || (list || []).flatMap((i) => i.more || []).find((x) => x.id === c)?.name || `#${c}`;
  return (
    <Pane testid="bouquet-order-list" title={`In this bouquet · ${list ? all.length : "…"}`}
      right={all.length > 1 && <>
        <Button icon={FolderTree} onClick={() => sortBy([(i) => i.category || "\uffff", (i) => i.name])} data-testid="bouquet-sort-category-btn" title="Ordenar por categoria"><span className="hidden sm:inline">Categoria</span></Button>
        <Button icon={ArrowDownAZ} onClick={() => sortBy([(i) => i.name])} data-testid="bouquet-sort-name-btn" title="Ordenar A–Z"><span className="hidden sm:inline">A–Z</span></Button>
        <Button icon={Trash2} variant="danger" onClick={() => { if (!sure) return setSure(true); ops.setIds([]); cats.forEach((c) => ops.follow(c, false)); setSure(false); }} onBlur={() => setSure(false)} data-testid="bouquet-clear-btn">{sure ? "Sure?" : <span className="hidden sm:inline">Limpar</span>}</Button>
      </>}>
      {cats.length > 0 && (
        <div className="px-3 py-2 border-b border-white/10 flex flex-wrap items-center gap-1.5" data-testid="bouquet-followed">
          <span className="text-[10px] uppercase tracking-wider text-emerald-300 inline-flex items-center gap-1"><RefreshCw className="w-3 h-3" />Auto-adicionar</span>
          {cats.map((c) => (
            <span key={c} className="inline-flex items-center gap-1 pl-2 pr-1 h-6 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-[11px] text-emerald-200" data-testid={`bouquet-followed-${c}`}>
              {catName(c)}<button type="button" title="Parar de adicionar conteúdo novo desta categoria" onClick={() => ops.follow(c, false)} className="p-0.5 hover:text-white" data-testid={`bouquet-unfollow-${c}`}><X className="w-3 h-3" /></button>
            </span>
          ))}
        </div>
      )}
      {all.length > 8 && <SearchBox q={q} setQ={setQ} placeholder="Buscar neste bouquet…" testid="bouquet-in-search-input" />}
      {!list ? <Loading /> : (
        <div className="flex-1 overflow-y-auto overscroll-contain">
          {all.length === 0 && <p className="text-xs text-slate-500 p-4" data-testid="bouquet-empty">Nada ainda. Adicione categorias inteiras ou itens avulsos em "Adicionar conteúdo".</p>}
          {shown.slice(0, n).map((id) => {
            const i = all.indexOf(id);
            return (
              <div key={id} draggable={canMove} onDragStart={() => setDrag(i)} onDragOver={(e) => canMove && e.preventDefault()} onDrop={() => { if (drag !== null) move(drag, i); setDrag(null); }} onDragEnd={() => setDrag(null)}
                className={cx("flex items-center gap-1.5 pl-1 pr-2 h-11 sm:h-9 border-b border-white/5 text-[13px] text-slate-200 hover:bg-white/5", drag === i && "opacity-40")} data-testid={`bouquet-order-${id}`}>
                {canMove ? <GripVertical className="hidden sm:block w-4 h-4 text-slate-600 cursor-grab shrink-0" /> : <span className="hidden sm:block w-4" />}
                <span className="font-mono text-[10px] text-slate-600 w-9 text-right shrink-0">{i + 1}</span>
                <div className="flex-1 min-w-0"><div className="truncate">{by[id].name}</div><div className="truncate text-[10px] text-slate-500 sm:hidden">{by[id].category}</div></div>
                <span className="hidden sm:block text-[10px] text-slate-500 truncate max-w-[30%]">{by[id].category}</span>
                {canMove && <>
                  <button type="button" disabled={i === 0} onClick={() => move(i, i - 1)} className="h-8 w-8 inline-flex items-center justify-center rounded text-slate-400 hover:bg-white/10 disabled:opacity-25" data-testid={`bouquet-order-up-${id}`}><ChevronUp className="w-4 h-4" /></button>
                  <button type="button" disabled={i === all.length - 1} onClick={() => move(i, i + 1)} className="h-8 w-8 inline-flex items-center justify-center rounded text-slate-400 hover:bg-white/10 disabled:opacity-25" data-testid={`bouquet-order-down-${id}`}><ChevronDown className="w-4 h-4" /></button>
                </>}
                <button type="button" title="Remover" onClick={() => ops.remove([id])} className="h-8 w-8 inline-flex items-center justify-center rounded text-slate-500 hover:text-rose-300 hover:bg-rose-500/15" data-testid={`bouquet-remove-${id}`}><X className="w-4 h-4" /></button>
              </div>
            );
          })}
          {shown.length > n && <button type="button" onClick={() => setN(n + STEP * 4)} className="w-full h-10 text-xs text-orange-300 hover:bg-white/5" data-testid="bouquet-order-more-btn">Show more ({shown.length - n} left)</button>}
        </div>
      )}
      {all.length > 1 && <p className="px-3 py-2 border-t border-white/10 text-[11px] text-slate-500">Arraste ou use as setas para reordenar. Os apps seguem quando Configurações › Ordem dos canais estiver em "Ordem dos bouquets".</p>}
    </Pane>
  );
}

// bulk action of the Live Streams / Movies / Series lists
export function AddToBouquet({ kind, ids, done, bouquets }) {
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState([]);
  const [busy, setBusy] = useState(null);
  const toast = useToast();
  if (!bouquets?.length) return null;
  const run = async (action) => {
    setBusy(action);
    try {
      await api("/admin/bouquets/items", { method: "POST", body: { kind, ids, bouquet_ids: pick, action } });
      toast(`${ids.length} item${ids.length > 1 ? "s" : ""} ${action === "add" ? "added to" : "removed from"} ${pick.length} bouquet${pick.length > 1 ? "s" : ""}`);
      setOpen(false); setPick([]); done();
    } catch (e) { toast(e.message, "err"); }
    setBusy(null);
  };
  const flip = (id) => setPick((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  return (
    <>
      <Button icon={ListPlus} onClick={() => setOpen(true)} data-testid="bulk-bouquet-btn">Adicionar ao bouquet</Button>
      <Modal open={open} onClose={() => setOpen(false)} title={`${ids.length} selected · choose bouquets`} testid="bulk-bouquet-modal"
        footer={<>
          <Button variant="danger" icon={X} disabled={!pick.length} loading={busy === "remove"} onClick={() => run("remove")} data-testid="bulk-bouquet-remove-btn">Remover deles</Button>
          <Button variant="primary" icon={Plus} disabled={!pick.length} loading={busy === "add"} onClick={() => run("add")} data-testid="bulk-bouquet-add-btn">{pick.length ? `Add to ${pick.length} bouquet${pick.length > 1 ? "s" : ""}` : "Pick a bouquet"}</Button>
        </>}>
        <div className="grid sm:grid-cols-2 gap-1.5">
          {bouquets.map((b) => (
            <button type="button" key={b.id} onClick={() => flip(b.id)} data-testid={`bulk-bouquet-${b.id}`}
              className={cx("flex items-center gap-2.5 px-3 h-11 rounded-md border text-left text-[13px] transition-colors", pick.includes(b.id) ? "border-orange-500/60 bg-orange-600/15 text-orange-100" : "border-white/10 text-slate-300 hover:border-white/20")}>
              <span className={cx("w-4 h-4 rounded inline-flex items-center justify-center border shrink-0", pick.includes(b.id) ? "bg-orange-600 border-orange-600 text-white" : "border-slate-600")}>{pick.includes(b.id) && <Check className="w-3 h-3" />}</span>
              <span className="truncate">{b.name}</span>
            </button>
          ))}
        </div>
      </Modal>
    </>
  );
}
