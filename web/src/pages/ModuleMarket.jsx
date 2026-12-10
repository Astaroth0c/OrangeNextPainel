import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowUpCircle, CheckCircle2, ExternalLink, ShieldCheck, Store } from "lucide-react";
import { api, ghUrl } from "../api";
import { Button, Card, useToast } from "../ui";
import { Creator } from "./ModuleReview";

// module market: modules listed in the NexPanel repository, installed from their GitHub repository through the usual check
function MarketItem({ e, full, onInstall, onUpdate }) {
  const [busy, setBusy] = useState(false);
  const run = async (f) => { setBusy(true); try { await f(); } finally { setBusy(false); } };
  return (
    <div className="p-4 rounded-lg border border-white/10 bg-white/[0.02] flex flex-col gap-2" data-testid={`market-item-${e.id}`}>
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="text-sm font-medium text-slate-100">{e.name}</span>
        <span className="font-mono text-[11px] text-slate-500" data-testid={`market-version-${e.id}`}>v{e.version}</span>
        {e.category && <span className="text-[10px] px-1.5 py-0.5 rounded bg-white/5 text-slate-400">{e.category}</span>}
        <Creator name={e.author} url={e.author_url} testid={`market-author-${e.id}`} />
      </div>
      <p className="text-[11px] text-slate-400 leading-relaxed">{e.description}</p>
      <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
        {e.installed == null
          ? full && <Button variant="primary" icon={ShieldCheck} loading={busy} onClick={() => run(() => onInstall(e))} data-testid={`market-install-${e.id}`}>Instalar</Button>
          : <span className="text-[11px] text-emerald-300 inline-flex items-center gap-1" data-testid={`market-installed-${e.id}`}><CheckCircle2 className="w-3.5 h-3.5" />Installed v{e.installed}</span>}
        {e.update_available && full && <Button icon={ArrowUpCircle} loading={busy} onClick={() => run(() => onUpdate(e))} data-testid={`market-update-${e.id}`}>Update to v{e.version}</Button>}
        <a href={ghUrl(e.repo)} target="_blank" rel="noreferrer" className="text-[11px] text-orange-300 hover:underline inline-flex items-center gap-1" data-testid={`market-repo-${e.id}`}>{e.repo}<ExternalLink className="w-3 h-3" /></a>
      </div>
    </div>
  );
}

export function ModuleMarket({ rows, full, onReview }) {
  const toast = useToast();
  const [list, setList] = useState(null);
  useEffect(() => { api("/admin/modules/market").then((d) => setList(d.rows || [])).catch(() => setList([])); }, [rows]);
  const install = (e) => api("/admin/modules/github", { method: "POST", body: { url: e.repo } }).then(onReview).catch((x) => toast(x.message, "err"));
  const update = (e) => api(`/admin/modules/${e.module_id}/update`, { method: "POST" }).then(onReview).catch((x) => toast(x.message, "err"));
  return (
    <Card className="mt-4 p-4" data-testid="module-market">
      <div className="flex items-center gap-2 mb-1"><Store className="w-5 h-5 text-orange-300" /><span className="text-sm font-medium text-slate-100">Loja de módulos</span></div>
      <p className="text-[11px] text-slate-500 mb-3">Módulos feitos pela comunidade. Cada um é verificado antes de instalar, como qualquer módulo; o painel avisa quando o criador publica uma versão nova.</p>
      {!list ? <p className="text-xs text-slate-500">Carregando…</p> : list.length === 0 ? <p className="text-xs text-slate-500" data-testid="market-empty">A loja de módulos não pôde ser lida agora.</p>
        : <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{list.map((e) => <MarketItem key={e.id} e={e} full={full} onInstall={install} onUpdate={update} />)}</div>}
    </Card>
  );
}

// top bar: updates published by module creators
export function ModuleUpdatesPill() {
  const [n, setN] = useState(0);
  useEffect(() => {
    const load = () => api("/admin/modules").then((d) => setN((d.rows || []).filter((m) => m.update_available).length)).catch(() => {});
    load();
    const t = setInterval(load, 600000);
    window.addEventListener("np-modules", load);
    return () => { clearInterval(t); window.removeEventListener("np-modules", load); };
  }, []);
  if (!n) return null;
  return <Link to="/modules" className="hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-md bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-[11px]" data-testid="topbar-module-updates">
    <ArrowUpCircle className="w-3.5 h-3.5" />{n} module update{n > 1 ? "s" : ""}</Link>;
}
