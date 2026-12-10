import { useEffect, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { LayoutDashboard, Users, ScrollText, Menu, LogOut, X, Wifi, UserCircle, Network, Tv, Tv2, LifeBuoy, ChevronRight, Puzzle, ShoppingBag } from "lucide-react";
import { api } from "./api";
import { ADMIN_PAGES, can, pageOk } from "./perms";
import { useAuth } from "./App";
import { cx, Tip } from "./ui";
import { fmt } from "./api";
import { TicketBell } from "./TicketBell";
import { ReloadBar, UpdateBanner } from "./UpdateBanner";
import { CardsLink, MassEditLink, QuickToolsMenu, RenewalApprovals } from "./QuickTools";
import { ModuleUpdatesPill } from "./pages/ModuleMarket";
import { Run, Safe, SafeBar, Slot, useHook, useMenuHook } from "./panelHooks";

// menus only show what the user's group allows
function adminMenu(user) {
  const out = [];
  ADMIN_PAGES.filter((p) => !p.top && !p.hidden && pageOk(user, p)).forEach((p) => {
    let g = out.find((x) => x[0] === p.group);
    if (!g) out.push((g = [p.group, []]));
    g[1].push([p.path, p.label, p.icon, (p.sub || []).filter((s) => !s[2] || can(user, s[2])), p.tip]);
  });
  out.push(["Conta", [["/account", "Minha Conta", UserCircle]]]);
  return out;
}
const resellerMenu = (user) => [["Revenda", [["/", "Painel", LayoutDashboard], ["/lines", "Minhas Linhas", Users],
  ...(can(user, "create_subresellers") || user.has_children ? [["/subresellers", "Sub-revendedores", Network]] : []),
  ["/store", "Loja", ShoppingBag],
  ...(can(user, "view_content") ? [["/content", "Conteúdo", Tv]] : []),
  ...(can(user, "view_connections") ? [["/connections", "Conexões", Wifi]] : []), ["/devices", "MAG & Enigma2", Tv2], ["/tickets", "Chamados", LifeBuoy], ["/logs", "Atividade", ScrollText]]],
  ["Conta", [["/account", "Minha conta", UserCircle]]]];

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const navId = (s) => s.toLowerCase().replace(/[^a-z]+/g, "-");
const NAV_ROW = "flex items-center gap-2.5 px-3 h-8 rounded-md text-xs font-medium transition-colors";
const NAV_ON = "bg-orange-600/15 text-orange-300 shadow-[inset_2px_0_0_#f97316]";
const NAV_OFF = "text-slate-400 hover:text-slate-100 hover:bg-white/5";
const ACTIONS = ["new", "import", "order"];

// the sub item showing the current page: same path and all its query values (most specific wins); "Add ..." links are never current
function currentSub(sub, loc) {
  const cur = new URLSearchParams(loc.search);
  let best = -1;
  let score = -1;
  sub.forEach(([, u], i) => {
    const [p, q = ""] = u.split("?");
    const ps = [...new URLSearchParams(q)];
    if (p !== loc.pathname || ps.some(([k]) => ACTIONS.includes(k)) || !ps.every(([k, v]) => cur.get(k) === v)) return;
    if (ps.length > score) { best = i; score = ps.length; }
  });
  return best;
}

// XC VM style menu: the page, and under it Add / Manage / Import / Mass edit
function NavMenu({ to, label, Icon, sub, tip, onNav }) {
  const loc = useLocation();
  const here = loc.pathname === to || sub.some(([, u]) => u.split("?")[0] === loc.pathname);
  const [open, setOpen] = useState(here);
  // like XC VM: the menu of the current page is open, the others close when you change page
  useEffect(() => { setOpen(here); }, [loc.pathname]); // eslint-disable-line react-hooks/exhaustive-deps
  const cur = here ? currentSub(sub, loc) : -1;
  const id = slug(label);
  return (
    <div>
      <div className="flex items-center">
        <NavLink to={to} onClick={onNav} data-testid={`nav-${navId(label)}`} className={cx(NAV_ROW, "flex-1 min-w-0", here ? NAV_ON : NAV_OFF)}>
          <Icon className="w-4 h-4 shrink-0" /><span className="truncate">{label}</span><Tip text={tip} className="ml-auto shrink-0" />
        </NavLink>
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} title={open ? "Ocultar" : "Mostrar as opções"} data-testid={`nav-toggle-${id}`}
          className="h-8 w-7 shrink-0 inline-flex items-center justify-center rounded-md text-slate-500 hover:text-slate-200 hover:bg-white/5">
          <ChevronRight className={cx("w-3.5 h-3.5 transition-transform", open && "rotate-90")} />
        </button>
      </div>
      {open && (
        <div className="ml-[21px] pl-2.5 my-0.5 border-l border-white/10 space-y-px" data-testid={`nav-sub-${id}`}>
          {sub.map(([l, u], i) => (
            <Link key={u} to={u} onClick={onNav} data-testid={`nav-sub-${id}-${slug(l)}`}
              className={cx("flex items-center h-7 px-2 rounded text-[11px] transition-colors", i === cur ? "text-orange-300 bg-orange-600/10" : "text-slate-500 hover:text-slate-100 hover:bg-white/5")}>{l}</Link>
          ))}
        </div>
      )}
    </div>
  );
}

// pages added by the installed modules (Modules group of the menu)
function useModuleMenu(user) {
  const [items, setItems] = useState([]);
  useEffect(() => {
    if (user.role === "admin" && !can(user, "modules")) return undefined;
    const load = () => api(user.role === "admin" ? "/admin/modules/menu" : "/reseller/modules/menu").then((l) => setItems(Array.isArray(l) ? l : [])).catch(() => setItems([]));
    load();
    window.addEventListener("np-modules", load);
    return () => window.removeEventListener("np-modules", load);
  }, [user]);
  return items;
}

// the menu the user may see: [group, [[path, label, Icon, [[sub label, link]...]]...]], the modules' pages last
function useMenu(user) {
  const mods = useModuleMenu(user);
  const groups = user.role === "admin" ? adminMenu(user) : resellerMenu(user);
  if (mods.length) groups.push(["Módulos", mods.map((m) => [`/m/${m.id}${m.path === "/" ? "" : m.path}`, m.label, Puzzle])]);
  // the modules may change it all (window.NexPanel.ui.menu): groups, pages, their order, their sub-menus
  return menuShape(useMenuHook(groups, { user }));
}

// a menu changed by a module: only well-formed groups and pages, an icon for each
const isIcon = (I) => typeof I === "function" || (I && typeof I === "object");
const menuShape = (gs) => gs.filter((g) => Array.isArray(g) && typeof g[0] === "string" && Array.isArray(g[1]))
  .map(([n, items]) => [n, items.filter((i) => Array.isArray(i) && typeof i[0] === "string")
    .map(([p, l, I, sub, tip]) => [p, String(l ?? p), isIcon(I) ? I : Puzzle, Array.isArray(sub) ? sub.filter((x) => Array.isArray(x) && typeof x[1] === "string") : [], typeof tip === "string" ? tip : undefined])])
  .filter(([, items]) => items.length);

function Nav({ onNav }) {
  const { user } = useAuth();
  const groups = useMenu(user);
  return (
    <nav className="space-y-5">
      {groups.map(([g, items]) => (
        <div key={g}>
          <div className="px-3 mb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-600">{g}</div>
          {items.map(([to, label, Icon, sub, tip]) => (sub?.length ? <NavMenu key={to} to={to} label={label} Icon={Icon} sub={sub} tip={tip} onNav={onNav} /> : (
            <NavLink key={to} to={to} end={to === "/"} onClick={onNav} data-testid={`nav-${navId(label)}`}
              className={({ isActive }) => cx(NAV_ROW, isActive ? NAV_ON : NAV_OFF)}>
              <Icon className="w-4 h-4 shrink-0" /><span className="truncate">{label}</span><Tip text={tip} className="ml-auto shrink-0" />
            </NavLink>
          )))}
        </div>
      ))}
    </nav>
  );
}

function Brand({ name }) {
  return (
    <div className="flex items-center gap-2 px-3">
      <img src="/favicon.svg" alt="" className="w-7 h-7" />
      <span className="font-mono font-bold text-sm text-slate-100 tracking-tight truncate">{name || "OrangeNextPainel"}</span>
    </div>
  );
}

// header parts, shared with a module's frame (window.NexPanel.ui.layout)
const Credits = ({ user }) => (
  <span className="px-2.5 py-1 rounded-md bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-mono" data-testid="topbar-credits">
    {fmt.credits(user.credits)} créditos
  </span>
);
const UserBox = ({ user }) => (
  <Link to="/account" title="Minha conta" className="text-right leading-tight min-w-0 hidden sm:block rounded px-1.5 py-0.5 hover:bg-white/5 transition-colors" data-testid="topbar-account-link">
    <div className="text-xs font-semibold text-slate-200 truncate max-w-[140px]" data-testid="topbar-username">{user.username}</div>
    <div className="text-[10px] uppercase tracking-wider text-slate-500" data-testid="topbar-group">{user.group_name || user.role}</div>
  </Link>
);
const LogoutBtn = ({ onClick }) => (
  <button title="Sair" onClick={onClick} className="p-2 rounded text-slate-400 hover:text-rose-300 hover:bg-rose-500/10" data-testid="logout-btn"><LogOut className="w-4 h-4" /></button>
);
const Footer = ({ info }) => (
  <footer className="px-6 py-3 border-t border-white/5 text-[10px] font-mono text-slate-600 flex justify-between" data-testid="app-footer">
    <span>{info.service_name || "OrangeNextPainel"} <a href="https://github.com/Mightyjay396/nexpanel" target="_blank" rel="noreferrer" className="hover:text-slate-400 underline decoration-dotted underline-offset-2">Powered by NexPanel</a></span><span data-testid="footer-version">OrangeNextPainel v{info.version || "…"}</span>
  </footer>
);

// modules' additions above / under every page
function PageTop() { const { user, info } = useAuth(); const location = useLocation(); return <Slot name="page.top" ctx={{ user, info, location }} />; }
function PageBottom() { const { user, info } = useAuth(); const location = useLocation(); return <Slot name="page.bottom" ctx={{ user, info, location }} />; }

// a module's frame (module API 3): what it may place, the page itself is ctx.outlet
function ModuleLayout({ fn }) {
  const { user, logout, info } = useAuth();
  const nav = useNavigate();
  const loc = useLocation();
  const menu = useMenu(user);
  const out = () => { logout(); nav("/"); };
  const admin = user.role === "admin";
  const ctx = {
    user, info, menu, location: loc, navigate: nav, logout: out, can: (k) => can(user, k), outlet: <Outlet />,
    parts: { Brand, QuickToolsMenu, MassEditLink, CardsLink, ModuleUpdatesPill, TicketBell, ReloadBar, UpdateBanner, SafeBar, Credits, UserBox, LogoutBtn, Footer },
    el: {
      brand: <Brand name={info.service_name} />,
      tools: [admin && can(user, "quick_tools") && <QuickToolsMenu key="qt" />, admin && can(user, "mass_edit") && <MassEditLink key="me" />, admin && can(user, "cards") && <CardsLink key="cd" />, admin && can(user, "cards") && <RenewalApprovals key="ra" />].filter(Boolean),
      right: [user.role === "reseller" && <Credits key="cr" user={user} />, admin && can(user, "modules") && <ModuleUpdatesPill key="mu" />,
        (!admin || can(user, "tickets")) && <TicketBell key="tb" admin={admin} />, <UserBox key="ub" user={user} />, <LogoutBtn key="lo" onClick={out} />].filter(Boolean),
      banners: [<SafeBar key="sb" />, <ReloadBar key="rb" info={info} />, admin && can(user, "updates") && <UpdateBanner key="ub" />].filter(Boolean),
      headerLeft: <Slot name="header.left" ctx={{ user, info }} />, headerRight: <Slot name="header.right" ctx={{ user, info }} />,
      pageTop: <Slot name="page.top" ctx={{ user, info, location: loc }} />, pageBottom: <Slot name="page.bottom" ctx={{ user, info, location: loc }} />,
      footer: <Footer info={info} />,
    },
  };
  return <Run fn={fn} ctx={ctx} />;
}

// the panel's frame, or the one of a module (the panel's own if that one fails)
export default function Layout() {
  const h = useHook("layout");
  if (!h) return <PanelLayout />;
  return <Safe key={h.id} id={h.id} what="menu" fallback={<PanelLayout />}><ModuleLayout fn={h.fn} /></Safe>;
}

function PanelLayout() {
  const { user, logout, info } = useAuth();
  const [open, setOpen] = useState(false);
  const nav = useNavigate();
  return (
    <div className="flex h-full">
      <aside className="hidden lg:flex w-60 shrink-0 flex-col justify-between bg-side border-r border-white/10 py-4 px-3 overflow-y-auto">
        <div className="space-y-6"><Brand name={info.service_name} /><Nav /></div>
        <div className="px-3 text-[10px] font-mono text-slate-600" data-testid="sidebar-version">OrangeNextPainel v{info.version || "…"}</div>
      </aside>
      {open && (
        <div className="lg:hidden fixed inset-0 z-50 bg-black/70 backdrop-blur-md" onClick={() => setOpen(false)}>
          <aside className="rise w-72 h-full bg-side border-r border-white/10 py-4 px-3 space-y-6 overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between"><Brand name={info.service_name} /><button onClick={() => setOpen(false)} className="p-1 text-slate-400" data-testid="drawer-close-btn"><X className="w-4 h-4" /></button></div>
            <Nav onNav={() => setOpen(false)} />
            <div className="px-3 text-[10px] font-mono text-slate-600">OrangeNextPainel v{info.version || "…"}</div>
          </aside>
        </div>
      )}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-40 h-14 bg-base/90 backdrop-blur-md border-b border-white/10 px-3 sm:px-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button className="lg:hidden p-1.5 rounded text-slate-300 hover:bg-white/10" onClick={() => setOpen(true)} data-testid="mobile-menu-btn"><Menu className="w-5 h-5" /></button>
            {user.role === "admin" && can(user, "quick_tools") && <QuickToolsMenu />}
            {user.role === "admin" && can(user, "mass_edit") && <MassEditLink />}
            {user.role === "admin" && can(user, "cards") && <CardsLink />}
            {user.role === "admin" && can(user, "cards") && <RenewalApprovals />}
            <span className="text-xs text-slate-500 hidden xl:block font-mono">{user?.public_url || info.public_url}</span>
            <Slot name="header.left" ctx={{ user, info }} />
          </div>
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <Slot name="header.right" ctx={{ user, info }} />
            {user.role === "reseller" && <Credits user={user} />}
            {user.role === "admin" && can(user, "modules") && <ModuleUpdatesPill />}
            {(user.role !== "admin" || can(user, "tickets")) && <TicketBell admin={user.role === "admin"} />}
            <UserBox user={user} />
            <LogoutBtn onClick={() => { logout(); nav("/"); }} />
          </div>
        </header>
        <SafeBar />
        <ReloadBar info={info} />
        {user.role === "admin" && can(user, "updates") && <UpdateBanner />}
        <main className="flex-1 overflow-y-auto">
          <div className="p-3 sm:p-5 lg:p-6 max-w-[1700px] mx-auto pb-6"><PageTop /><Outlet /><PageBottom /></div>
          <Footer info={info} />
        </main>
      </div>
    </div>
  );
}
