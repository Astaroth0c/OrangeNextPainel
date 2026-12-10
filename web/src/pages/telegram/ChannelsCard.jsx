import { useEffect, useState } from "react";
import { ListPlus, Plus, Search, Trash2, Tv } from "lucide-react";
import { api } from "../../api";
import { Button, Card, IconBtn, Input, Tabs, useToast } from "../../ui";
import { CardHead, NumIn, setIn } from "./bits";

// which channels send alerts (all 24/7 ones, or a chosen list) and when a channel counts as down / unstable
export function ChannelsCard({ cfg, setCfg, chans, setChans, alwaysOn }) {
  const ch = cfg.channels;
  const set = (k, v) => setCfg(setIn(cfg, ["channels", k], v));
  return (
    <Card data-testid="tg-channels-card">
      <CardHead icon={Tv} title="Canais a observar" sub="Só estes canais enviam alertas, com o nome deles na mensagem" />
      <div className="p-5 space-y-4">
        <Tabs value={ch.scope} onChange={(v) => set("scope", v)} testid="tg-scope"
          tabs={[["always_on", `All 24/7 channels (${alwaysOn})`], ["selected", `Only the channels I choose (${chans.length})`]]} />
        {ch.scope === "selected" && <Picker chans={chans} setChans={setChans} />}
        <div className="grid sm:grid-cols-2 gap-3 text-[11px] text-slate-400">
          <div className="rounded-md border border-white/5 bg-white/[0.02] px-3 py-2 leading-7" data-testid="tg-down-after">
            Channel down alert after{<NumIn value={ch.down_after_s} min={10} max={3600} onChange={(v) => set("down_after_s", v)} testid="tg-down-after-input" />}seconds down
          </div>
          <div className="rounded-md border border-white/5 bg-white/[0.02] px-3 py-2 leading-7" data-testid="tg-flap">
            Restarting often:{<NumIn value={ch.flap_cuts} min={2} max={100} onChange={(v) => set("flap_cuts", v)} testid="tg-flap-cuts-input" w="w-14" />}cuts within
            {<NumIn value={ch.flap_window_min} min={5} max={1440} onChange={(v) => set("flap_window_min", v)} testid="tg-flap-window-input" />}min
          </div>
        </div>
      </div>
    </Card>
  );
}

function Picker({ chans, setChans }) {
  const toast = useToast();
  const [q, setQ] = useState("");
  const [res, setRes] = useState([]);
  useEffect(() => {
    if (!q.trim()) { setRes([]); return undefined; }
    const t = setTimeout(() => api("/admin/telegram/channels", { query: { q } }).then(setRes).catch(() => {}), 250);
    return () => clearTimeout(t);
  }, [q]);
  const has = (id) => chans.some((c) => c.id === id);
  const add = (rows) => setChans([...chans, ...rows.filter((r) => !has(r.id))].sort((a, b) => a.name.localeCompare(b.name)));
  const all = () => api("/admin/telegram/channels", { query: { always_on: 1 } }).then((r) => { add(r); toast(`${r.length} channels 24/7 added`); });
  return (
    <div className="space-y-3" data-testid="tg-picker">
      <div className="flex flex-wrap gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Buscar um canal por nome ou ID" className="pl-8" data-testid="tg-picker-search" />
        </div>
        <Button icon={ListPlus} onClick={all} data-testid="tg-picker-add-always-btn">Adicionar todos os canais 24/7</Button>
        {chans.length > 0 && <Button variant="danger" icon={Trash2} onClick={() => setChans([])} data-testid="tg-picker-clear-btn">Remover todos</Button>}
      </div>
      {res.length > 0 && (
        <div className="rounded-md border border-orange-500/20 bg-orange-500/5 max-h-52 overflow-y-auto divide-y divide-white/5" data-testid="tg-picker-results">
          {res.map((r) => (
            <button key={r.id} disabled={has(r.id)} onClick={() => add([r])} data-testid={`tg-picker-result-${r.id}`}
              className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-left hover:bg-white/5 disabled:opacity-40">
              <Plus className="w-3.5 h-3.5 text-orange-300" /><span className="flex-1 truncate text-slate-200">{r.name}</span>
              {r.always_on && <span className="text-[10px] text-emerald-300">24/7</span>}<span className="font-mono text-[10px] text-slate-500">#{r.id}</span>
            </button>
          ))}
        </div>
      )}
      <Chosen chans={chans} setChans={setChans} />
    </div>
  );
}

function Chosen({ chans, setChans }) {
  if (!chans.length) return <p className="text-[11px] text-amber-300/90" data-testid="tg-picker-empty">Nenhum canal escolhido: nenhum alerta de canal será enviado.</p>;
  return (
    <div className="rounded-md border border-white/10 max-h-64 overflow-y-auto divide-y divide-white/5" data-testid="tg-picker-chosen">
      {chans.map((c) => (
        <div key={c.id} className="flex items-center gap-2 px-3 py-1.5 text-xs" data-testid={`tg-picker-chosen-${c.id}`}>
          <span className="flex-1 truncate text-slate-200">{c.name}</span>
          {c.always_on && <span className="text-[10px] text-emerald-300">24/7</span>}<span className="font-mono text-[10px] text-slate-500">#{c.id}</span>
          <IconBtn icon={Trash2} tone="danger" title="Remover" onClick={() => setChans(chans.filter((x) => x.id !== c.id))} data-testid={`tg-picker-remove-${c.id}`} />
        </div>
      ))}
    </div>
  );
}
