import { useState } from "react";
import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { LayoutDashboard, Users, ScrollText, Menu, LogOut, X, Wifi, UserCircle, Network, Tv, Tv2, LifeBuoy } from "lucide-react";
import { ADMIN_PAGES, can, pageOk } from "./perms";
import { useAuth } from "./App";
import { cx } from "./ui";
import { fmt } from "./api";
import { TicketBell } from "./TicketBell";
import { ReloadBar, UpdateBanner } from "./UpdateBanner";
import { MassEditLink, QuickToolsMenu } from "./QuickTools";

// menus only show what the user's group allows
function adminMenu(user) {
  const out = [];
  ADMIN_PAGES.filter((p) => !p.top && pageOk(user, p)).forEach((p) => {
    let g = out.find((x) => x[0] === p.group);
    if (!g) out.push((g = [p.group, []]));
    g[1].push([p.path, p.label, p.icon]);
  });
  out.push(["Account", [["/account", "My Account", UserCircle]]]);
  return out;
}
const resellerMenu = (user) => [["Reseller", [["/", "Dashboard", LayoutDashboard], ["/lines", "My Lines", Users],
  ...(can(user, "create_subresellers") || user.has_children ? [["/subresellers", "Sub-resellers", Network]] : []),
  ...(can(user, "view_content") ? [["/content", "Content", Tv]] : []),
  ...(can(user, "view_connections") ? [["/connections", "Connections", Wifi]] : []), ["/devices", "MAG & Enigma2", Tv2], ["/tickets", "Tickets", LifeBuoy], ["/logs", "Activity", ScrollText]]]];

function Nav({ onNav }) {
  const { user } = useAuth();
  const groups = user.role === "admin" ? adminMenu(user) : resellerMenu(user);
  return (
    <nav className="space-y-5">
      {groups.map(([g, items]) => (
        <div key={g}>
          <div className="px-3 mb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-600">{g}</div>
          {items.map(([to, label, Icon]) => (
            <NavLink key={to} to={to} end={to === "/"} onClick={onNav} data-testid={`nav-${label.toLowerCase().replace(/[^a-z]+/g, "-")}`}
              className={({ isActive }) => cx("flex items-center gap-2.5 px-3 h-8 rounded-md text-xs font-medium transition-colors",
                isActive ? "bg-blue-600/15 text-blue-300 shadow-[inset_2px_0_0_#3b82f6]" : "text-slate-400 hover:text-slate-100 hover:bg-white/5")}>
              <Icon className="w-4 h-4" />{label}
            </NavLink>
          ))}
        </div>
      ))}
    </nav>
  );
}

function Brand({ name }) {
  return (
    <div className="flex items-center gap-2 px-3">
      <img src="/favicon.svg" alt="" className="w-7 h-7" />
      <span className="font-mono font-bold text-sm text-slate-100 tracking-tight truncate">{name || "NexPanel"}</span>
    </div>
  );
}

export default function Layout() {
  const { user, logout, info } = useAuth();
  const [open, setOpen] = useState(false);
  const nav = useNavigate();
  return (
    <div className="flex h-full">
      <aside className="hidden lg:flex w-60 shrink-0 flex-col justify-between bg-side border-r border-white/10 py-4 px-3 overflow-y-auto">
        <div className="space-y-6"><Brand name={info.service_name} /><Nav /></div>
        <div className="px-3 text-[10px] font-mono text-slate-600" data-testid="sidebar-version">NexPanel v{info.version || "…"}</div>
      </aside>
      {open && (
        <div className="lg:hidden fixed inset-0 z-50 bg-black/70 backdrop-blur-md" onClick={() => setOpen(false)}>
          <aside className="rise w-72 h-full bg-side border-r border-white/10 py-4 px-3 space-y-6 overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between"><Brand name={info.service_name} /><button onClick={() => setOpen(false)} className="p-1 text-slate-400" data-testid="drawer-close-btn"><X className="w-4 h-4" /></button></div>
            <Nav onNav={() => setOpen(false)} />
            <div className="px-3 text-[10px] font-mono text-slate-600">NexPanel v{info.version || "…"}</div>
          </aside>
        </div>
      )}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-40 h-14 bg-base/90 backdrop-blur-md border-b border-white/10 px-3 sm:px-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button className="lg:hidden p-1.5 rounded text-slate-300 hover:bg-white/10" onClick={() => setOpen(true)} data-testid="mobile-menu-btn"><Menu className="w-5 h-5" /></button>
            {user.role === "admin" && can(user, "quick_tools") && <QuickToolsMenu />}
            {user.role === "admin" && can(user, "mass_edit") && <MassEditLink />}
            <span className="text-xs text-slate-500 hidden xl:block font-mono">{user?.public_url || info.public_url}</span>
          </div>
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            {user.role === "reseller" && (
              <span className="px-2.5 py-1 rounded-md bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-xs font-mono" data-testid="topbar-credits">
                {fmt.credits(user.credits)} credits
              </span>
            )}
            {(user.role !== "admin" || can(user, "tickets")) && <TicketBell admin={user.role === "admin"} />}
            <div className="text-right leading-tight min-w-0 hidden sm:block">
              <div className="text-xs font-semibold text-slate-200 truncate max-w-[140px]" data-testid="topbar-username">{user.username}</div>
              <div className="text-[10px] uppercase tracking-wider text-slate-500" data-testid="topbar-group">{user.group_name || user.role}</div>
            </div>
            <button title="Log out" onClick={() => { logout(); nav("/"); }} className="p-2 rounded text-slate-400 hover:text-rose-300 hover:bg-rose-500/10" data-testid="logout-btn"><LogOut className="w-4 h-4" /></button>
          </div>
        </header>
        <ReloadBar info={info} />
        {user.role === "admin" && can(user, "updates") && <UpdateBanner />}
        <main className="flex-1 overflow-y-auto">
          <div className="p-3 sm:p-5 lg:p-6 max-w-[1700px] mx-auto pb-6"><Outlet /></div>
          <footer className="px-6 py-3 border-t border-white/5 text-[10px] font-mono text-slate-600 flex justify-between" data-testid="app-footer">
            <span>{info.service_name || "NexPanel"}</span><span data-testid="footer-version">NexPanel v{info.version || "…"}</span>
          </footer>
        </main>
      </div>
    </div>
  );
}
