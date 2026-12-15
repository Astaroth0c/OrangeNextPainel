import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { api, auth } from "./api";
import { ToastProvider } from "./ui";
import Layout from "./Layout";
import TelegramBot from "./pages/telegram/TelegramBot";
import Login from "./pages/Login";
import Dashboard from "./pages/Dashboard";
import Connections from "./pages/Connections";
import { Streams, CreatedChannels, Movies, Series, EpisodesAll, Categories } from "./pages/Content";
import Modules, { ModuleFrame } from "./pages/Modules";
import Bouquets from "./pages/Bouquets";
import Epg from "./pages/Epg";
import { Lines, Resellers, Packages } from "./pages/Business";
import Store from "./pages/Store";
import Dns from "./pages/Dns";
import Payments from "./pages/Payments";
import Audience from "./pages/Audience";
import ProxiesHub from "./pages/ProxiesHub";
import Logs from "./pages/Logs";
import Security from "./pages/Security";
import SettingsPage from "./pages/Settings";
import Servers from "./pages/Servers";
import WatchFolders from "./pages/WatchFolders";
import Providers from "./pages/Providers";
import Recordings from "./pages/Recordings";
import Import from "./pages/Import";
import ImportList from "./pages/ImportList";
import Backups from "./pages/Backups";
import Updates from "./pages/Updates";
import MassEdit from "./pages/MassEdit";
import Cards from "./pages/Cards";
import { Tickets, Blocks, ResaleAlerts, Devices } from "./pages/Support";
import { ResellerHome, ResellerLines, ResellerLogs, SubResellers, ResellerContent } from "./pages/Reseller";
import ResellerAccount from "./pages/ResellerProfile";
import { Groups, Admins, AccessCodes, MyAccount } from "./pages/Access";
import { ApiPage } from "./pages/ApiKeys";
import { ADMIN_PAGES, can, pageOk } from "./perms";
import { PageSlot, loadPanelScripts, modulePages, np, useReg } from "./panelHooks";

const Ctx = createContext(null);
export const useAuth = () => useContext(Ctx);
np.useAuth = useAuth;

// the modules' own pages (window.NexPanel.ui.page at an address the panel does not have)
const extraRoutes = (taken) => modulePages().filter((p) => !taken.includes(p)).map((p) => <Route key={`mod${p}`} path={p.slice(1)} element={<PageSlot path={p} own={null} />} />);

export default function App() {
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);
  const [info, setInfo] = useState({});

  const refresh = useCallback(() => api("/auth/me").then(setUser).catch(() => setUser(null)), []);
  useEffect(() => {
    // info.version = installed version (re-read every minute), info.ui_version = version of the interface in this tab
    const same = (o, x) => Object.keys(x).every((k) => o[k] === x[k]);
    const load = () => api("/info").then((x) => setInfo((o) => same(o, x) ? o : { ...x, ui_version: o.ui_version || x.version })).catch(() => {});
    const vis = () => document.visibilityState === "visible" && load();
    load();
    const t = setInterval(load, 60000);
    document.addEventListener("visibilitychange", vis);
    (auth.token ? refresh() : Promise.resolve()).finally(() => setReady(true));
    const out = () => setUser(null);
    window.addEventListener("np-logout", out);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", vis); window.removeEventListener("np-logout", out); };
  }, [refresh]);

  // the modules' panel scripts (their frame / Status cell) before the first page, again after a change on the Modules page
  const [uiReady, setUiReady] = useState(false);
  const role = user?.role;
  const uid = user?.id;
  useEffect(() => {
    if (!uid) { setUiReady(false); return undefined; }
    let live = true;
    loadPanelScripts(role).finally(() => live && setUiReady(true));
    const again = () => loadPanelScripts(role);
    window.addEventListener("np-modules", again);
    return () => { live = false; window.removeEventListener("np-modules", again); };
  }, [uid, role]);

  const logout = () => { api("/auth/logout", { method: "POST" }).catch(() => {}); auth.set(null); setUser(null); };
  if (!ready) return null;
  return (
    <ToastProvider>
      <Ctx.Provider value={{ user, setUser, logout, refresh, info }}>
        <BrowserRouter basename={window.NP_CODE ? `/${window.NP_CODE}` : undefined}>
          {!user ? <Login /> : !uiReady ? null : user.role === "admin" ? <AdminRoutes user={user} /> : (
<ResellerRoutes user={user} />
          )}
        </BrowserRouter>
      </Ctx.Provider>
    </ToastProvider>
  );
}

const PAGES = {
  dashboard: <Dashboard />, connections: <Connections admin />, streams: <Streams />, created_channels: <CreatedChannels />, movies: <Movies />, series: <Series />, episodes: <EpisodesAll />, import_list: <ImportList />, modules: <Modules />, categories: <Categories />,
  bouquets: <Bouquets />, epg: <Epg />, lines: <Lines />, resellers: <Resellers />, packages: <Packages />, store: <Store />, proxies: <ProxiesHub />, logs: <Logs />,
  servers: <Servers />, watch_folders: <WatchFolders />, providers: <Providers />, settings: <SettingsPage />, groups: <Groups />, admins: <Admins />,
  access_codes: <AccessCodes />, api: <ApiPage />, recordings: <Recordings />, import: <Import />, backups: <Backups />, updates: <Updates />,
  tickets: <Tickets admin />, blocks: <Blocks />, alerts: <ResaleAlerts />, devices: <Devices admin />, mass_edit: <MassEdit />, cards: <Cards />,
  telegram: <TelegramBot />, security: <Security />, dns: <Dns />, payments: <Payments />, audience: <Audience />,
};

// admins only get the pages their group allows (the API checks the same rules)
// each page may be replaced or wrapped by a module (PageSlot: the panel's own when none, or when the module fails)
function AdminRoutes({ user }) {
  useReg();
  const allowed = ADMIN_PAGES.filter((p) => p.path && pageOk(user, p));
  const home = can(user, "dashboard") ? <PageSlot path="/" own={<Dashboard />} /> : <Navigate to={allowed[0]?.path || "/account"} replace />;
  const taken = ["/", "/account", ...ADMIN_PAGES.filter((p) => p.path).map((p) => p.path)];
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={home} />
        {allowed.filter((p) => p.path !== "/").map((p) => <Route key={p.key} path={p.path.slice(1)} element={<PageSlot path={p.path} own={PAGES[p.key]} />} />)}
        {can(user, "modules") && <Route path="m/:id/*" element={<ModuleFrame />} />}
        <Route path="account" element={<PageSlot path="/account" own={<MyAccount />} />} />
        {extraRoutes(taken)}
        <Route path="*" element={home} />
      </Route>
    </Routes>
  );
}

function ResellerRoutes({ user }) {
  useReg();
  const pages = [
    ["/lines", <ResellerLines key="l" />, true], ["/connections", <Connections key="c" />, can(user, "view_connections")],
    ["/content", <ResellerContent key="ct" />, can(user, "view_content")], ["/subresellers", <SubResellers key="s" />, can(user, "create_subresellers") || user.has_children],
    ["/store", <Store key="st" />, true],
    ["/logs", <ResellerLogs key="lg" />, true], ["/devices", <Devices key="d" />, true], ["/tickets", <Tickets key="t" />, true],
    ["/renewal-card", <Navigate key="rc" to="/account?tab=renewal" replace />, true], ["/account", <ResellerAccount key="a" />, true],
  ];
  const home = <PageSlot path="/" own={<ResellerHome />} />;
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={home} />
        {pages.filter((p) => p[2]).map(([p, el]) => <Route key={p} path={p.slice(1)} element={<PageSlot path={p} own={el} />} />)}
        <Route path="m/:id/*" element={<ModuleFrame area="reseller" />} />
        {extraRoutes(["/", ...pages.map((p) => p[0])])}
        <Route path="*" element={home} />
      </Route>
    </Routes>
  );
}
