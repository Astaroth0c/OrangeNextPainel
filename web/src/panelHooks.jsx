import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import * as Kit from "./ui";
import { api, fmt } from "./api";

// module API 3 (module.json "panel_ui"): the script of a module, loaded in the panel after sign-in, may change the whole
// panel through window.NexPanel.ui: its frame (layout), its menu, any page (replace, wrap, or new pages), the columns of any
// list, named places (slots), its look (css), the Live Streams Status cell. A module turned off or removed: all its changes
// go at once, the panel is as before. A change that fails is left out (the panel's own shows). ?np_safe=1 opens the panel
// without module scripts (examples/modules/README.md, "Panel UI").
const KINDS = ["layout", "streamStatus", "menu", "columns", "fields", "page", "slot", "css"];
const reg = Object.fromEntries(KINDS.map((k) => [k, []]));
const subs = new Set();
const loaded = new Map();
const emit = () => subs.forEach((f) => f());
const who = (id) => id || document.currentScript?.dataset?.npModule || "module";

// one entry per module, place (key) and kind: registering again replaces it
function put(kind, key, val, id) {
  const m = who(id);
  reg[kind] = [...reg[kind].filter((x) => !(x.id === m && x.key === key)), { id: m, key, ...val }];
  if (kind === "css") {
    document.querySelectorAll(`style[data-np-module="${m}"][data-np-css="${key}"]`).forEach((s) => s.remove());
    const s = document.createElement("style");
    s.dataset.npModule = m;
    s.dataset.npCss = key;
    s.textContent = val.text;
    document.head.appendChild(s);
  }
  emit();
}
const fnOk = (f) => typeof f === "function";

// the global's name is built when the panel runs: renaming "NexPanel" in the panel's files (a rebrand) cannot break the code
const GLOBAL = ["Nex", "Panel"].join("");
export const np = {
  api: 3, React, jsx: jsxRuntime, router: { Link, NavLink, Navigate, Outlet, useLocation, useNavigate, useParams, useSearchParams }, icons: {}, components: Kit, request: api, fmt,
  ui: {
    layout: (fn, id) => fnOk(fn) && put("layout", "", { fn }, id),
    streamStatus: (fn, id) => fnOk(fn) && put("streamStatus", "", { fn }, id),
    menu: (fn, id) => fnOk(fn) && put("menu", "", { fn }, id),
    columns: (list, fn, id) => fnOk(fn) && typeof list === "string" && put("columns", list, { fn }, id),
    fields: (list, fn, id) => fnOk(fn) && typeof list === "string" && put("fields", list, { fn }, id),
    page: (path, fn, id) => fnOk(fn) && /^\/[A-Za-z0-9/_-]*$/.test(path || "") && !/^\/(api|modules|m)(\/|$)/.test(path) && put("page", path, { fn }, id),
    slot: (name, fn, id) => fnOk(fn) && typeof name === "string" && put("slot", name, { fn }, id),
    css: (text, key = "main", id) => typeof text === "string" && put("css", String(key), { text }, id),
  },
};
window[GLOBAL] = np;

export function safeMode() {
  try {
    if (new URLSearchParams(window.location.search).get("np_safe") === "1") sessionStorage.setItem("np_safe", "1");
    return sessionStorage.getItem("np_safe") === "1";
  } catch { return false; }
}

export function leaveSafeMode() {
  try { sessionStorage.removeItem("np_safe"); } catch { /* private mode */ }
  const u = new URL(window.location.href);
  u.searchParams.delete("np_safe");
  window.location.replace(u.toString());
}

// re-render when a module adds or drops a change
export function useReg() {
  const [n, set] = React.useState(0);
  React.useEffect(() => {
    const f = () => set((x) => x + 1);
    subs.add(f);
    return () => subs.delete(f);
  }, []);
  return n;
}

// the last replacement registered for this place (null: the panel's own)
export function useHook(kind, key = "") {
  useReg();
  const l = reg[kind].filter((x) => x.key === key);
  return l.length ? l[l.length - 1] : null;
}

// changes that pass the value along (menu, columns): each module's in turn; one that fails is skipped
function chain(kind, key, value, ctx) {
  return reg[kind].filter((x) => x.key === key).reduce((v, x) => {
    try {
      const r = x.fn(v, ctx);
      return Array.isArray(r) ? r : v;
    } catch (e) { console.error(`NexPanel: module ${x.id} failed (${kind} ${key}), skipped`, e); return v; }
  }, value);
}
export const useMenuHook = (groups, ctx) => { useReg(); return chain("menu", "", groups, ctx); };
// columns changed by a module: only those with a key; a cell that fails shows empty
const safeCol = (c) => (typeof c.render !== "function" ? c : { ...c, render: (r) => { try { return c.render(r); } catch (e) { console.error(`NexPanel: column ${c.key} failed`, e); return null; } } });
export const useColumnsHook = (list, cols, ctx) => {
  useReg();
  if (!Array.isArray(cols) || !reg.columns.some((x) => x.key === list)) return cols;
  return chain("columns", list, cols, ctx).filter((c) => c && typeof c.key === "string").map(safeCol);
};
export const useFieldsHook = (list, fields, ctx) => { useReg(); return Array.isArray(fields) ? chain("fields", list, fields, ctx) : fields; };
export const modulePages = () => reg.page.map((x) => x.key);

function drop(id) {
  KINDS.forEach((k) => { reg[k] = reg[k].filter((x) => x.id !== id); });
  document.querySelectorAll(`[data-np-module="${id}"]`).forEach((s) => s.remove());
}

function inject(m) {
  loaded.set(m.id, m.src);
  return new Promise((done) => {
    const s = document.createElement("script");
    s.src = m.src;
    s.async = false;
    s.dataset.npModule = m.id;
    s.onload = s.onerror = () => done();
    document.head.appendChild(s);
  });
}

// the scripts of the enabled modules for this user, again after a change on the Modules page; waits 3 s at most
export async function loadPanelScripts(role) {
  if (safeMode()) return;
  let list;
  try { list = await api(role === "admin" ? "/admin/modules/panel_ui" : "/reseller/modules/panel_ui"); } catch { return; }
  if (!Array.isArray(list)) return;
  const want = new Map(list.map((m) => [m.id, m.src]));
  let gone = false;
  [...loaded.keys()].forEach((id) => { if (want.get(id) !== loaded.get(id)) { loaded.delete(id); drop(id); gone = true; } });
  if (gone) emit();
  const todo = list.filter((m) => !loaded.has(m.id));
  // every lucide icon, for the scripts only (a part of the interface loaded when a module script is there)
  if (todo.length && !np.icons.Menu) {
    try { np.icons = { ...(await import("lucide-react")) }; } catch { /* the scripts get no icons */ }
  }
  await Promise.race([Promise.all(todo.map(inject)), new Promise((r) => setTimeout(r, 3000))]);
}

// a module's replacement, the panel's own when it fails
export class Safe extends React.Component {
  constructor(p) { super(p); this.state = { err: null }; }
  static getDerivedStateFromError(err) { return { err }; }
  componentDidCatch(err) { console.error(`NexPanel: module ${this.props.id} failed (${this.props.what}), the panel's own is shown`, err); }
  render() { return this.state.err ? (this.props.fallback ?? null) : this.props.children; }
}

export const Run = ({ fn, ctx }) => fn(ctx) ?? null;

// a named place where modules add things ("header.left", "header.right", "page.top", "page.bottom", "dashboard.top", ...)
export function Slot({ name, ctx }) {
  useReg();
  const l = reg.slot.filter((x) => x.key === name);
  if (!l.length) return null;
  return l.map((x) => <Safe key={x.id} id={x.id} what={`slot ${name}`}><Run fn={x.fn} ctx={{ ...ctx, slot: name }} /></Safe>);
}

// a page of the panel (own), or the module's page at that address (ctx.own: the panel's page, to wrap it; null = new page)
export function PageSlot({ path, own }) {
  const h = useHook("page", path);
  const loc = useLocation();
  const navigate = useNavigate();
  const missing = <p className="p-6 text-xs text-slate-500" data-testid="module-page-missing">Esta página pertence a um módulo que está desligado.</p>;
  if (!h) return own ?? missing;
  return <Safe key={h.id} id={h.id} what={`page ${path}`} fallback={own ?? missing}><Run fn={h.fn} ctx={{ own, path, location: loc, navigate }} /></Safe>;
}

export function SafeBar() {
  if (!safeMode()) return null;
  return (
    <div className="px-4 py-2 text-xs bg-amber-500/10 border-b border-amber-500/30 text-amber-200 flex items-center justify-between gap-3" data-testid="safe-mode-bar">
      <span>Modo seguro: os scripts dos módulos não são carregados nesta aba (o menu e as páginas próprios do painel).</span>
      <button type="button" onClick={leaveSafeMode} className="underline hover:text-amber-100" data-testid="safe-mode-leave-btn">Sair do modo seguro</button>
    </div>
  );
}
