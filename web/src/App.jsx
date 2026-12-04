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
import ProxiesHub from "./pages/ProxiesHub";
import Logs from "./pages/Logs";
import Security from "./pages/Security";
import SettingsPage from "./pages/Settings";
import Servers from "./pages/Servers";
import WatchFolders from "./pages/WatchFolders";
import Providers from "./pages/Providers";
import Recordings from "./pages/Recordings";
import Import from "./pages/Import";
import Backups from "./pages/Backups";
import Updates from "./pages/Updates";
import MassEdit from "./pages/MassEdit";
import { Tickets, Blocks, ResaleAlerts, Devices } from "./pages/Support";
import { ResellerHome, ResellerLines, ResellerLogs, SubResellers, ResellerContent } from "./pages/Reseller";
import { Groups, Admins, AccessCodes, MyAccount } from "./pages/Access";
import { ApiPage } from "./pages/ApiKeys";
import { ADMIN_PAGES, can, pageOk } from "./perms";

const Ctx = createContext(null);
export const useAuth = () => useContext(Ctx);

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

  const logout = () => { api("/auth/logout", { method: "POST" }).catch(() => {}); auth.set(null); setUser(null); };
  if (!ready) return null;
  return (
    <ToastProvider>
      <Ctx.Provider value={{ user, setUser, logout, refresh, info }}>
        <BrowserRouter basename={window.NP_CODE ? `/${window.NP_CODE}` : undefined}>
          {!user ? <Login /> : user.role === "admin" ? <AdminRoutes user={user} /> : (
            <Routes>
              <Route element={<Layout />}>
                <Route index element={<ResellerHome />} />
                <Route path="lines" element={<ResellerLines />} />
                {can(user, "view_connections") && <Route path="connections" element={<Connections />} />}
                {can(user, "view_content") && <Route path="content" element={<ResellerContent />} />}
                {(can(user, "create_subresellers") || user.has_children) && <Route path="subresellers" element={<SubResellers />} />}
                <Route path="logs" element={<ResellerLogs />} />
                <Route path="devices" element={<Devices />} />
                <Route path="tickets" element={<Tickets />} />
                <Route path="m/:id/*" element={<ModuleFrame area="reseller" />} />
                <Route path="*" element={<ResellerHome />} />
              </Route>
            </Routes>
          )}
        </BrowserRouter>
      </Ctx.Provider>
    </ToastProvider>
  );
}

const PAGES = {
  dashboard: <Dashboard />, connections: <Connections admin />, streams: <Streams />, created_channels: <CreatedChannels />, movies: <Movies />, series: <Series />, episodes: <EpisodesAll />, modules: <Modules />, categories: <Categories />,
  bouquets: <Bouquets />, epg: <Epg />, lines: <Lines />, resellers: <Resellers />, packages: <Packages />, proxies: <ProxiesHub />, logs: <Logs />,
  servers: <Servers />, watch_folders: <WatchFolders />, providers: <Providers />, settings: <SettingsPage />, groups: <Groups />, admins: <Admins />,
  access_codes: <AccessCodes />, api: <ApiPage />, recordings: <Recordings />, import: <Import />, backups: <Backups />, updates: <Updates />,
  tickets: <Tickets admin />, blocks: <Blocks />, alerts: <ResaleAlerts />, devices: <Devices admin />, mass_edit: <MassEdit />,
  telegram: <TelegramBot />, security: <Security />,
};

// admins only get the pages their group allows (the API checks the same rules)
function AdminRoutes({ user }) {
  const allowed = ADMIN_PAGES.filter((p) => p.path && pageOk(user, p));
  const home = can(user, "dashboard") ? <Dashboard /> : <Navigate to={allowed[0]?.path || "/account"} replace />;
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={home} />
        {allowed.filter((p) => p.path !== "/").map((p) => <Route key={p.key} path={p.path.slice(1)} element={PAGES[p.key]} />)}
        {can(user, "modules") && <Route path="m/:id/*" element={<ModuleFrame />} />}
        <Route path="account" element={<MyAccount />} />
        <Route path="*" element={home} />
      </Route>
    </Routes>
  );
}
