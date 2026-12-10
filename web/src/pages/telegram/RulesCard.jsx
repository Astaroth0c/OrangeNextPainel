import { useState } from "react";
import { Cpu, HardDrive, MemoryStick, Radio, RotateCcw, Server, ServerCrash, Tv } from "lucide-react";
import { Button, Card, Toggle, cx } from "../../ui";
import { CardHead, NumIn } from "./bits";

const RULES = [
  { k: "offline", icon: ServerCrash, title: "Servidor offline", text: (n) => <>No report from the server for{n("after_s", 20, 3600)}seconds</> },
  { k: "engine", icon: RotateCcw, title: "Reinício da engine ou reboot", text: () => "Most channels reconnect at once, or the server reboots. A seamless engine switch is not reported." },
  { k: "cpu", icon: Cpu, title: "High CPU", live: "cpu", text: (n) => <>CPU at{n("pct", 50, 99)}% or more for{n("for_min", 0, 120)}min</> },
  { k: "ram", icon: MemoryStick, title: "High RAM", live: "ram", text: (n) => <>RAM used at{n("pct", 50, 99)}% or more for{n("for_min", 0, 120)}min</> },
  { k: "disk", icon: HardDrive, title: "Disk almost full", live: "disk", text: (n) => <>Disk used at{n("pct", 50, 99)}% or more</> },
  { k: "channel_down", icon: Tv, title: "Canal fora do ar", text: () => "A monitored channel running on this server stays down (delay set in Channels)" },
  { k: "channel_flap", icon: Radio, title: "Canal reiniciando com frequência", text: () => "A monitored channel on this server cuts too often (limit set in Channels)" },
];
const ROLE = { main: "Main", lb: "LB", proxy: "Proxy" };

// rules per server; servers without their own rules follow the default ones
export function RulesCard({ cfg, setCfg, servers }) {
  const [sel, setSel] = useState("defaults");
  const custom = sel !== "defaults" && !!cfg.servers[sel];
  const rules = sel === "defaults" ? cfg.defaults : cfg.servers[sel] || cfg.defaults;
  const srv = servers.find((s) => String(s.id) === sel);
  const put = (k, f, v) => {
    const r = { ...rules, [k]: { ...rules[k], [f]: v } };
    setCfg(sel === "defaults" ? { ...cfg, defaults: r } : { ...cfg, servers: { ...cfg.servers, [sel]: r } });
  };
  const reset = () => { const s = { ...cfg.servers }; delete s[sel]; setCfg({ ...cfg, servers: s }); };
  const toAll = () => setCfg({ ...cfg, defaults: rules, servers: {} });
  return (
    <Card data-testid="tg-rules-card">
      <CardHead icon={Server} title="Alertas do servidor" sub="Escolha o que observar em cada servidor: principal, balanceadores e proxies">
        {custom && <Button onClick={reset} data-testid="tg-rules-reset-btn">Usar as regras padrão</Button>}
        {sel !== "defaults" && <Button onClick={toAll} data-testid="tg-rules-all-btn">Aplicar a todos os servidores</Button>}
      </CardHead>
      <div className="grid md:grid-cols-[200px_1fr]">
        <ServerList servers={servers} cfg={cfg} sel={sel} setSel={setSel} />
        <div className="divide-y divide-white/5" data-testid="tg-rules-list">
          {sel !== "defaults" && !custom && <p className="px-5 py-2.5 text-[11px] text-slate-500" data-testid="tg-rules-default-note">Este servidor segue as regras padrão. Mude algo abaixo para dar regras próprias a ele.</p>}
          {RULES.map((r) => <RuleRow key={r.k} def={r} rule={rules[r.k]} live={srv?.live?.[r.live]} put={(f, v) => put(r.k, f, v)} />)}
        </div>
      </div>
    </Card>
  );
}

function ServerList({ servers, cfg, sel, setSel }) {
  const item = (key, name, sub, extra) => (
    <button key={key} onClick={() => setSel(key)} data-testid={`tg-rules-server-${key}`}
      className={cx("w-full text-left px-4 py-2.5 border-l-2 transition-colors", sel === key ? "border-orange-500 bg-orange-600/10" : "border-transparent hover:bg-white/5")}>
      <div className="text-xs font-medium text-slate-200 truncate">{name}</div>
      <div className="text-[10px] text-slate-500 flex items-center gap-1.5">{sub}{extra}</div>
    </button>
  );
  return (
    <div className="border-b md:border-b-0 md:border-r border-white/5 py-1" data-testid="tg-rules-servers">
      {item("defaults", "Default rules", "every server without its own")}
      {servers.map((s) => item(String(s.id), s.name, ROLE[s.role] || s.role,
        <>{cfg.servers[String(s.id)] && <span className="text-orange-300">· own rules</span>}<span className={cx("w-1.5 h-1.5 rounded-full", s.live ? "bg-emerald-400" : "bg-rose-400")} /></>))}
    </div>
  );
}

function RuleRow({ def, rule, live, put }) {
  const Icon = def.icon;
  const n = (f, min, max) => <NumIn value={rule[f]} min={min} max={max} onChange={(v) => put(f, v)} testid={`tg-rule-${def.k}-${f}`} />;
  const hot = live != null && rule.pct != null && live >= rule.pct;
  return (
    <div className={cx("flex items-center gap-3 px-5 py-3 transition-opacity", !rule.on && "opacity-55")} data-testid={`tg-rule-${def.k}`}>
      <Icon className="w-4 h-4 text-slate-400 shrink-0" />
      <div className="flex-1 min-w-0">
        <div className="text-xs font-medium text-slate-200 flex items-center gap-2">{def.title}
          {live != null && <span className={cx("font-mono text-[10px] px-1.5 rounded", hot ? "bg-rose-500/15 text-rose-300" : "bg-white/5 text-slate-400")} data-testid={`tg-rule-${def.k}-now`}>now {live}%</span>}
        </div>
        <div className="text-[11px] text-slate-500 leading-7">{def.text(n)}</div>
      </div>
      <Toggle checked={rule.on} onChange={(v) => put("on", v)} label="" testid={`tg-rule-${def.k}-toggle`} />
    </div>
  );
}
