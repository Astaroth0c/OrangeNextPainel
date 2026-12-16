import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Plus, Server, Network, Globe, ShieldCheck, KeyRound, Globe2, Link2 } from "lucide-react";
import { useAuth } from "../App";
import { can } from "../perms";
import { Button, Modal, PageHead, Tabs } from "../ui";
import Servers from "./Servers";
import { useUrlAction, useUrlTab } from "../urlAction";
import { ChannelSourceProxies } from "./Business";
import AntiBlock from "./AntiBlock";

const TYPES = [
  { k: "socks5", label: "Proxy SOCKS5", icon: Network, perm: "proxies", text: "Um proxy SOCKS5 que já existe (host, porta, login). Seus servidores o usam para buscar as fontes dos canais, e um proxy VPS pode sair por ele (anti-bloqueio)." },
  { k: "http", label: "Proxy HTTP", icon: Globe, perm: "proxies", text: "Um proxy HTTP que já existe (host, porta, login). Seus servidores o usam para buscar as fontes dos canais, e um proxy VPS pode sair por ele (anti-bloqueio)." },
  { k: "vps", label: "Instalar num VPS", icon: Server, perm: "servers", text: "O painel instala um proxy no seu VPS por SSH, para esconder seus servidores (Ativar proxy). Para anti-bloqueio, use o Relay anti-bloqueio abaixo." },
  { k: "region", label: "Região anti-bloqueio", icon: Globe2, perm: "proxies", text: "Países (ex.: GB) cujos espectadores passam por proxies escolhidos, com liga/desliga para dia de jogo." },
  { k: "relay", label: "Relay anti-bloqueio (VPS / HTTPS / SOCKS5)", icon: Link2, perm: "proxies", text: "Os espectadores da região conectam nele e ficam nele; ele busca o que assistem do servidor certo. Não precisa escolher servidor. Um VPS já instalado pode ser escolhido." },
];

function TypePicker({ open, onClose, onPick, user }) {
  return (
    <Modal open={open} onClose={onClose} title="Adicionar proxy" testid="proxy-type-modal">
      <div className="space-y-2">
        {TYPES.filter((t) => can(user, t.perm)).map(({ k, label, icon: Icon, text }) => (
          <button key={k} type="button" onClick={() => onPick(k)} data-testid={`proxy-type-${k}`}
            className="w-full flex items-start gap-3 p-3 rounded-md border border-white/10 bg-white/[0.02] text-left transition-colors hover:border-orange-500/50 hover:bg-orange-500/10">
            <span className="w-9 h-9 shrink-0 rounded-md bg-orange-600/15 border border-orange-500/30 grid place-items-center"><Icon className="w-4 h-4 text-orange-300" /></span>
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
  const tabs = [can(user, "servers") && ["servers", "Proteção do servidor (VPS)", ShieldCheck], (can(user, "proxies") || can(user, "servers")) && ["regions", "Regiões anti-bloqueio", Globe2],
    can(user, "proxies") && ["sources", "Fontes dos canais (SOCKS5 / HTTP)", KeyRound]].filter(Boolean);
  const [tab, setTab] = useUrlTab("tab", tabs.map(([k]) => k), tabs[0][0]);
  useEffect(() => { if (sp.get("open") && can(user, "proxies")) setTab("sources"); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [pick, setPick] = useState(false);
  const add = useUrlAction("new");
  useEffect(() => { if (add) setPick(true); }, [add]);
  const [vpsTick, setVpsTick] = useState(0);
  const [srcNew, setSrcNew] = useState(null);
  const [regTick, setRegTick] = useState(null);
  const choose = (k) => {
    setPick(false);
    if (k === "vps") { setTab("servers"); setVpsTick((n) => n + 1); }
    else if (k === "vps_relay") { setTab("servers"); setVpsTick((t) => ({ relay: true, n: (t?.n || 0) + 1 })); }
    else if (k === "region") { setTab("regions"); setRegTick((t) => ({ k: "region", n: (t?.n || 0) + 1 })); }
    else if (k === "relay") { setTab("regions"); setRegTick((t) => ({ k: "relay", n: (t?.n || 0) + 1 })); }
    else { setTab("sources"); setSrcNew({ form: { type: k, port: k === "socks5" ? 1080 : 8080 } }); }
  };
  return (
    <div className="space-y-4 rise" data-testid="proxies-hub">
      <PageHead title="Proxies" sub="Proxies VPS e relays HTTP(S) carregam espectadores (proteção do servidor, regiões anti-bloqueio). Proxies SOCKS5 e HTTP buscam as fontes dos canais.">
        <Button variant="primary" icon={Plus} onClick={() => setPick(true)} data-testid="add-proxy-btn">Adicionar proxy</Button>
      </PageHead>
      {tabs.length > 1 && <Tabs testid="proxies-tab" value={tab} onChange={setTab} tabs={tabs} />}
      {tab === "servers" ? <Servers view="proxies" addTick={vpsTick} /> : tab === "regions" ? <AntiBlock addTick={regTick} onAddVps={() => choose("vps_relay")} /> : <ChannelSourceProxies openNew={srcNew} />}
      <TypePicker open={pick} onClose={() => setPick(false)} onPick={choose} user={user} />
    </div>
  );
}
