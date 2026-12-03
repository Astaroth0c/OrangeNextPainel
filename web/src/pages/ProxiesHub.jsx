import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Plus, Server, Network, Globe, ShieldCheck, KeyRound } from "lucide-react";
import { useAuth } from "../App";
import { can } from "../perms";
import { Button, Modal, PageHead, Tabs } from "../ui";
import Servers from "./Servers";
import { useUrlAction, useUrlTab } from "../urlAction";
import { SourceProxies } from "./Business";

const TYPES = [
  { k: "socks5", label: "SOCKS5 proxy", icon: Network, perm: "proxies", text: "An existing SOCKS5 proxy (host, port, login). Your servers use it to fetch channel sources." },
  { k: "http", label: "HTTP proxy", icon: Globe, perm: "proxies", text: "An existing HTTP proxy (host, port, login). Your servers use it to fetch channel sources." },
  { k: "vps", label: "Install on a VPS", icon: Server, perm: "servers", text: "The panel installs a proxy on your VPS over SSH. It protects your servers: viewers connect to it and never see their address." },
];

function TypePicker({ open, onClose, onPick, user }) {
  return (
    <Modal open={open} onClose={onClose} title="Add proxy" testid="proxy-type-modal">
      <div className="space-y-2">
        {TYPES.filter((t) => can(user, t.perm)).map(({ k, label, icon: Icon, text }) => (
          <button key={k} type="button" onClick={() => onPick(k)} data-testid={`proxy-type-${k}`}
            className="w-full flex items-start gap-3 p-3 rounded-md border border-white/10 bg-white/[0.02] text-left transition-colors hover:border-blue-500/50 hover:bg-blue-500/10">
            <span className="w-9 h-9 shrink-0 rounded-md bg-blue-600/15 border border-blue-500/30 grid place-items-center"><Icon className="w-4 h-4 text-blue-300" /></span>
            <span className="min-w-0"><span className="block font-mono text-sm font-semibold">{label}</span><span className="block text-[11px] text-slate-400">{text}</span></span>
          </button>
        ))}
      </div>
    </Modal>
  );
}

export default function ProxiesHub() {
  const { user } = useAuth();
  const [sp] = useSearchParams();
  const tabs = [can(user, "servers") && ["servers", "Server protection (VPS)", ShieldCheck], can(user, "proxies") && ["sources", "Channel sources (SOCKS5 / HTTP)", KeyRound]].filter(Boolean);
  const [tab, setTab] = useUrlTab("tab", tabs.map(([k]) => k), tabs[0][0]);
  useEffect(() => { if (sp.get("open") && can(user, "proxies")) setTab("sources"); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [pick, setPick] = useState(false);
  const add = useUrlAction("new");
  useEffect(() => { if (add) setPick(true); }, [add]);
  const [vpsTick, setVpsTick] = useState(0);
  const [srcNew, setSrcNew] = useState(null);
  const choose = (k) => {
    setPick(false);
    if (k === "vps") { setTab("servers"); setVpsTick((n) => n + 1); }
    else { setTab("sources"); setSrcNew({ form: { type: k, port: k === "socks5" ? 1080 : 8080 } }); }
  };
  return (
    <div className="space-y-4 rise" data-testid="proxies-hub">
      <PageHead title="Proxies" sub="SOCKS5 and HTTP proxies fetch channel sources. Proxies installed on a VPS protect your servers from viewers.">
        <Button variant="primary" icon={Plus} onClick={() => setPick(true)} data-testid="add-proxy-btn">Add proxy</Button>
      </PageHead>
      {tabs.length > 1 && <Tabs testid="proxies-tab" value={tab} onChange={setTab} tabs={tabs} />}
      {tab === "servers" ? <Servers view="proxies" addTick={vpsTick} /> : <SourceProxies openNew={srcNew} />}
      <TypePicker open={pick} onClose={() => setPick(false)} onPick={choose} user={user} />
    </div>
  );
}
