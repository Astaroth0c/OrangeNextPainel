import { useCallback, useEffect, useState } from "react";
import { Check, FolderPlus, Link2 } from "lucide-react";
import { api } from "../api";
import { Button, Input, Select, cx, useToast } from "../ui";

const LANG_OPTS = [{ value: "fr", label: "Français" }, { value: "en", label: "English" }];
const nameIn = (r, lang) => (lang === "fr" && r.names.length > 1 ? r.names[1] : r.names[0]);

/* genres without a category: link the categories of the same name, create the missing ones */
function AutoCategories({ kind, rows, onDone }) {
  const toast = useToast();
  const [prefix, setPrefix] = useState("");
  const [lang, setLang] = useState("fr");
  const [busy, setBusy] = useState("");
  const free = rows.filter((r) => !r.category_id);
  const found = free.filter((r) => r.suggest_id).length;
  const toMake = free.filter((r) => !r.suggest_id);
  if (!free.length) return <div className="flex items-center gap-1.5 text-[11px] text-emerald-300" data-testid="genre-map-complete"><Check className="w-3.5 h-3.5" />Cada gênero vira uma categoria</div>;
  const run = async (create) => {
    setBusy(create ? "create" : "link");
    try {
      const d = await api("/admin/genre_map/auto", { method: "POST", body: { kind, create, prefix, lang } });
      toast(`${d.linked} linked to your categories · ${d.created} created`);
      onDone(d.rows);
    } catch (e) { toast(e.message, "err"); }
    setBusy("");
  };
  return (
    <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-3 space-y-2" data-testid="genre-map-setup">
      <div className="text-xs text-amber-200" data-testid="genre-map-free">{free.length} genre(s) have no category yet.</div>
      {found > 0 && <Button icon={Link2} loading={busy === "link"} onClick={() => run(false)} data-testid="genre-map-link-btn">Use my {found} categories with the same name</Button>}
      {toMake.length > 0 && (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-full sm:w-44"><Input placeholder="Prefixo (opcional)" value={prefix} onChange={(e) => setPrefix(e.target.value)} data-testid="genre-map-prefix" /></div>
            <div className="w-32"><Select value={lang} onChange={(e) => setLang(e.target.value)} options={LANG_OPTS} data-testid="genre-map-lang" /></div>
            <Button variant="primary" icon={FolderPlus} loading={busy === "create"} onClick={() => run(true)} data-testid="genre-map-create-btn">
              Create {toMake.length} categor{toMake.length > 1 ? "ies" : "y"}{found > 0 ? " + link the others" : ""}
            </Button>
          </div>
          <div className="text-[10px] text-slate-500" data-testid="genre-map-example">New categories: {toMake.slice(0, 3).map((r) => `${prefix}${nameIn(r, lang)}`).join(", ")}{toMake.length > 3 ? "…" : ""}</div>
        </div>
      )}
    </div>
  );
}

function GenreRow({ r, cats, bouquets, save }) {
  const [open, setOpen] = useState(false);
  const bq = r.bouquet_ids || [];
  return (
    <div className="px-2.5 py-1.5" data-testid={`genre-row-${r.genre_id}`}>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-xs truncate">{r.name}</div>
          {r.names.length > 1 && <div className="text-[10px] text-slate-500 truncate">{r.names.slice(1).join(" · ")}</div>}
        </div>
        <div className="w-36 sm:w-48 shrink-0">
          <Select value={r.category_id ?? ""} placeholder="Sem categoria" options={cats.map((c) => ({ value: c.id, label: c.name }))}
            onChange={(e) => save(r, { category_id: e.target.value ? Number(e.target.value) : null })} data-testid={`genre-cat-${r.genre_id}`} />
        </div>
        <button type="button" onClick={() => setOpen(!open)} data-testid={`genre-bq-toggle-${r.genre_id}`}
          className={cx("shrink-0 text-[10px] font-mono px-1.5 py-1 rounded border transition-colors", bq.length ? "border-orange-500/40 text-orange-300" : "border-white/10 text-slate-500 hover:text-slate-300")}>
          {bq.length ? `${bq.length} bq` : "+ bq"}
        </button>
      </div>
      {open && (
        <div className="flex flex-wrap gap-1.5 pt-1.5" data-testid={`genre-bq-${r.genre_id}`}>
          {bouquets.length === 0 && <span className="text-[10px] text-slate-500">Nenhum bouquet ainda</span>}
          {bouquets.map((b) => {
            const on = bq.includes(b.id);
            return (
              <button type="button" key={b.id} onClick={() => save(r, { bouquet_ids: on ? bq.filter((x) => x !== b.id) : [...bq, b.id] })} data-testid={`genre-bq-${r.genre_id}-${b.id}`}
                className={cx("px-2 py-0.5 rounded text-[11px] border transition-colors", on ? "bg-orange-600/25 border-orange-500/50 text-orange-200" : "border-white/10 text-slate-400 hover:text-slate-200")}>{b.name}</button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* XC_VM-style category allocation: each TMDB genre of the folder's type goes to a category (shared by every folder of that type) */
export function GenreMap({ form, set, lookups, reloadLookups }) {
  const toast = useToast();
  const kind = form.kind || "movie";
  const word = kind === "series" ? "series" : "movie";
  const [rows, setRows] = useState(null);
  const load = useCallback(() => api("/admin/genre_map", { query: { kind } }).then(setRows).catch(() => setRows([])), [kind]);
  useEffect(() => { setRows(null); load(); }, [load]);
  const cats = (lookups.categories || []).filter((c) => c.kind === kind);
  const mapped = (rows || []).filter((r) => r.category_id).length;
  const ready = mapped > 0 || !!form.category_id || !!form.fb_category_id;
  useEffect(() => { if (rows) set("genre_ready", ready ? 1 : null); }, [rows, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!lookups.categories) return;
    ["category_id", "fb_category_id"].forEach((k) => form[k] && !cats.some((c) => c.id === form[k]) && set(k, null));
  }, [kind, lookups.categories]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = async (r, patch) => {
    try { setRows(await api("/admin/genre_map", { method: "PUT", body: { kind, genre_id: r.genre_id, category_id: r.category_id, bouquet_ids: r.bouquet_ids, ...patch } })); }
    catch (e) { toast(e.message, "err"); }
  };
  if (!rows) return <div className="text-[11px] text-slate-500" data-testid="genre-map-loading">Carregando gêneros…</div>;
  return (
    <div className="space-y-2" data-testid="genre-map">
      <p className="text-[11px] text-slate-500">
        Each {word} goes into the category of its first TMDB genre that has one. Shared by every {word} watch folder. <span className="font-mono text-slate-400" data-testid="genre-map-count">{mapped}/{rows.length} mapped</span>
      </p>
      <AutoCategories kind={kind} rows={rows} onDone={(r) => { setRows(r); reloadLookups(); }} />
      <div className="rounded-md border border-white/10 divide-y divide-white/5 max-h-80 overflow-y-auto">
        {rows.map((r) => <GenreRow key={r.genre_id} r={r} cats={cats} bouquets={lookups.bouquets || []} save={save} />)}
      </div>
    </div>
  );
}
