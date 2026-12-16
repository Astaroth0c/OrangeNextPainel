import { useCallback, useEffect, useMemo, useState } from "react";
import { Save, Undo2 } from "lucide-react";
import { api } from "../../api";
import { Button, PageHead, Toggle, cx, usePoll, useToast } from "../../ui";
import { BotCard } from "./BotCard";
import { RulesCard } from "./RulesCard";
import { ChannelsCard } from "./ChannelsCard";
import { ActiveCard, DeliveryCard, LogCard } from "./FeedCards";
import { WebhookCard } from "./WebhookCard";

const draftOf = (d) => ({ cfg: d.config, chans: d.channels || [] });

export default function TelegramBot() {
  const toast = useToast();
  const [d, setD] = useState(null);
  const [cfg, setCfg] = useState(null);
  const [chans, setChans] = useState([]);
  const [token, setToken] = useState("");
  const [feed, setFeed] = useState({ active: [], log: [] });
  const [busy, setBusy] = useState(false);
  const load = useCallback((x) => { const { cfg: c, chans: ch } = draftOf(x); setD(x); setCfg(c); setChans(ch); setToken(""); setFeed(x); }, []);
  useEffect(() => { api("/admin/telegram").then(load).catch((e) => toast(e.message, "err")); }, [load, toast]);
  usePoll(() => d && api("/admin/telegram/feed").then(setFeed).catch(() => {}), 15000, [!!d]);
  const dirty = useMemo(() => d && (token.trim() !== "" || JSON.stringify(cfg) !== JSON.stringify(d.config)
    || chans.map((c) => c.id).join() !== (d.channels || []).map((c) => c.id).join()), [d, cfg, chans, token]);
  if (!d || !cfg) return <p className="text-xs text-slate-500" data-testid="tg-loading">Carregando…</p>;
  const save = (patch = {}) => {
    setBusy(true);
    const body = { ...cfg, ...patch, channels: { ...cfg.channels, ids: chans.map((c) => c.id) }, ...(token.trim() ? { token: token.trim() } : {}) };
    api("/admin/telegram", { method: "PUT", body }).then((x) => { load(x); toast("Telegram Bot settings saved"); })
      .catch((e) => toast(e.message, "err")).finally(() => setBusy(false));
  };
  const on = cfg.enabled;
  return (
    <div className="space-y-5" data-testid="telegram-page">
      <PageHead title="Telegram Bot" sub="Alertas sobre seus servidores e canais, enviados ao Telegram no momento em que algo dá errado">
        <span className={cx("inline-flex items-center gap-2 h-8 px-3 rounded-md border text-xs", on ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300" : "border-white/10 bg-white/5 text-slate-400")} data-testid="tg-status">
          <span className={cx("w-1.5 h-1.5 rounded-full", on ? "bg-emerald-400 animate-pulse" : "bg-slate-500")} />{on ? "Alerts on" : "Alerts off"}
        </span>
        <div className="h-8 px-3 rounded-md border border-white/10 flex items-center"><Toggle checked={on} onChange={(v) => setCfg({ ...cfg, enabled: v })} label="Enviar alertas" testid="tg-enabled-toggle" /></div>
        {dirty && <Button icon={Undo2} onClick={() => load(d)} data-testid="tg-discard-btn">Descartar</Button>}
        <Button variant="primary" icon={Save} loading={busy} disabled={!dirty} onClick={() => save()} data-testid="tg-save-btn">Salvar</Button>
      </PageHead>
      {dirty && <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-200" data-testid="tg-unsaved-note">Você tem alterações não salvas.</div>}
      <div className="grid xl:grid-cols-[minmax(0,1fr)_380px] gap-5 items-start">
        <div className="space-y-5 min-w-0">
          <BotCard cfg={cfg} token={token} setToken={setToken} chats={cfg.chats} setChats={(c) => setCfg({ ...cfg, chats: c })} />
          <WebhookCard />
          <RulesCard cfg={cfg} setCfg={setCfg} servers={d.servers} />
          <ChannelsCard cfg={cfg} setCfg={setCfg} chans={chans} setChans={setChans} alwaysOn={d.always_on} />
        </div>
        <div className="space-y-5 xl:sticky xl:top-0">
          <ActiveCard active={feed.active} />
          <DeliveryCard cfg={cfg} setCfg={setCfg} />
          <LogCard log={feed.log} />
        </div>
      </div>
    </div>
  );
}
