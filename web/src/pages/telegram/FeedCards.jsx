import { BellRing, CircleAlert, CircleArrowUp, Clock, History } from "lucide-react";
import { fmt } from "../../api";
import { Card, Toggle, cx } from "../../ui";
import { CardHead, NumIn, ago, setIn } from "./bits";

// grouping / cooldown / solved messages, and the update alerts
export function DeliveryCard({ cfg, setCfg }) {
  const u = cfg.updates;
  return (
    <Card data-testid="tg-delivery-card">
      <CardHead icon={BellRing} title="Entrega" sub="Agrupado e calmo: sem enxurrada de mensagens" />
      <div className="p-5 space-y-4 text-[11px] text-slate-400">
        <p className="leading-relaxed">Servidores e canais são verificados a cada 5 segundos. Tudo encontrado na mesma verificação chega como uma mensagem, um bloco por servidor.</p>
        <div className="leading-7" data-testid="tg-cooldown">Não repetir o mesmo alerta por
          <NumIn value={cfg.cooldown_min} min={1} max={1440} onChange={(v) => setCfg({ ...cfg, cooldown_min: v })} testid="tg-cooldown-input" />min</div>
        <Toggle checked={cfg.resolved} onChange={(v) => setCfg({ ...cfg, resolved: v })} label="Enviar uma mensagem quando o problema for resolvido" testid="tg-resolved-toggle" />
        <div className="pt-3 border-t border-white/5 flex flex-col items-start gap-2.5">
          <div className="flex items-center gap-2 text-xs font-medium text-slate-300"><CircleArrowUp className="w-3.5 h-3.5 text-slate-400" />Atualizações</div>
          <Toggle checked={u.available} onChange={(v) => setCfg(setIn(cfg, ["updates", "available"], v))} label="Uma nova versão do NexPanel está disponível" testid="tg-upd-available-toggle" />
          <Toggle checked={u.done} onChange={(v) => setCfg(setIn(cfg, ["updates", "done"], v))} label="Uma atualização terminou" testid="tg-upd-done-toggle" />
          <Toggle checked={u.failed} onChange={(v) => setCfg(setIn(cfg, ["updates", "failed"], v))} label="Uma atualização falhou" testid="tg-upd-failed-toggle" />
        </div>
      </div>
    </Card>
  );
}

const STATE = { sent: ["bg-rose-500/15 text-rose-300", "alert sent"], muted: ["bg-amber-500/15 text-amber-300", "repeat paused"], pending: ["bg-slate-500/15 text-slate-300", "waiting for the delay"] };

export function ActiveCard({ active }) {
  return (
    <Card data-testid="tg-active-card">
      <CardHead icon={CircleAlert} title="Problemas agora" sub="O que o bot está observando neste momento" tone="text-rose-300 bg-rose-500/10 border-rose-500/20">
        <span className={cx("font-mono text-xs", active.length ? "text-rose-300" : "text-emerald-300")} data-testid="tg-active-count">{active.length}</span>
      </CardHead>
      <div className="divide-y divide-white/5 max-h-72 overflow-y-auto" data-testid="tg-active-list">
        {!active.length && <p className="px-5 py-4 text-[11px] text-emerald-300/90" data-testid="tg-active-empty">Tudo certo.</p>}
        {active.map((a, i) => (
          <div key={i} className="px-5 py-2.5 space-y-1" data-testid={`tg-active-${i}`}>
            <div className="flex items-center gap-2 text-[11px]"><span className="text-slate-300 font-medium truncate">{a.server}</span>
              <span className={cx("px-1.5 rounded text-[10px]", STATE[a.state]?.[0])}>{STATE[a.state]?.[1]}</span>
              <span className="ml-auto text-slate-500 flex items-center gap-1 shrink-0"><Clock className="w-3 h-3" />{ago(a.since)}</span></div>
            <div className="text-xs text-slate-200 break-words">{a.text}</div>
          </div>
        ))}
      </div>
    </Card>
  );
}

export function LogCard({ log }) {
  return (
    <Card data-testid="tg-log-card">
      <CardHead icon={History} title="Mensagens enviadas" sub="As últimas 40 mensagens, exatamente como recebidas no Telegram" tone="text-slate-300 bg-white/5 border-white/10" />
      <div className="divide-y divide-white/5 max-h-[28rem] overflow-y-auto" data-testid="tg-log-list">
        {!log.length && <p className="px-5 py-4 text-[11px] text-slate-500" data-testid="tg-log-empty">Nenhuma mensagem enviada ainda.</p>}
        {log.map((l) => (
          <div key={l.id} className="px-5 py-3 space-y-1.5" data-testid={`tg-log-${l.id}`}>
            <div className="flex items-center gap-2 text-[10px]">
              <span className={cx("px-1.5 rounded", l.ok ? "bg-emerald-500/15 text-emerald-300" : "bg-rose-500/15 text-rose-300")}>{l.ok ? "delivered" : "failed"}</span>
              <span className="text-slate-500">{l.kind === "test" ? "test" : "alert"}</span><span className="ml-auto text-slate-500">{fmt.dateTime(l.at * 1000)}</span>
            </div>
            <pre className="whitespace-pre-wrap break-words font-sans text-[11px] leading-relaxed text-slate-300">{l.text.trim()}</pre>
            {l.error && <p className="text-[10px] text-rose-300 break-words">{l.error}</p>}
          </div>
        ))}
      </div>
    </Card>
  );
}
