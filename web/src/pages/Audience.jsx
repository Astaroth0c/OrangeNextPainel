import { useEffect, useState } from "react";
import { Radio, Users, AlertTriangle, MoonStar, ShieldAlert } from "lucide-react";
import { api, fmt } from "../api";
import { can } from "../perms";
import { useAuth } from "../App";
import { Button, Card, PageHead, Toggle, useToast } from "../ui";

export default function Audience() {
  const { user } = useAuth();
  const toast = useToast();
  const [d, setD] = useState(null);
  const [lock, setLock] = useState(false);
  const load = () => api("/admin/audience").then((x) => { setD(x); setLock(!!x.share_autolock); }).catch((e) => toast(e.message, "err"));
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t); }, []);
  const setLockOpt = async (v) => {
    setLock(v);
    try { await api("/admin/audience/share_autolock", { method: "POST", body: { value: v } }); toast(v ? "Bloqueio automático ligado" : "Bloqueio automático desligado"); } catch (e) { toast(e.message, "err"); }
  };
  const maxC = Math.max(1, ...(d?.samples || []).map((s) => s.conns || 0));
  return (
    <div className="space-y-4 rise" data-testid="audience-page">
      <PageHead title="Audiência" sub="Conexões ao vivo, canais mais vistos e quem compartilha senha"
        tip="Amostras a cada 5 minutos das conexões ao vivo; alertas de linha em IPs demais; clientes sumidos há 30 dias." />
      <div className="grid sm:grid-cols-3 gap-3">
        <Card className="p-4 flex items-center gap-3"><Radio className="w-5 h-5 text-orange-300" />
          <div><div className="text-2xl font-mono font-bold">{d?.now?.conns ?? "…"}</div><div className="text-[11px] text-slate-500">conexões agora</div></div></Card>
        <Card className="p-4 flex items-center gap-3"><Users className="w-5 h-5 text-orange-300" />
          <div><div className="text-2xl font-mono font-bold">{d?.now?.lines ?? "…"}</div><div className="text-[11px] text-slate-500">linhas assistindo</div></div></Card>
        <Card className="p-4 flex items-center gap-3"><MoonStar className="w-5 h-5 text-orange-300" />
          <div><div className="text-2xl font-mono font-bold">{d?.churn?.length ?? "…"}</div><div className="text-[11px] text-slate-500">sem uso há 30+ dias</div></div></Card>
      </div>

      <Card className="p-5">
        <h2 className="font-mono text-sm font-semibold mb-3">Últimas 24 horas (amostras de 5 min)</h2>
        <div className="flex items-end gap-[2px] h-28" data-testid="audience-chart">
          {(d?.samples || []).map((s, i) => (
            <div key={i} title={`${fmt.dateTime(s.taken_at)} · ${s.conns} conexões · ${s.lines} linhas`}
              className="flex-1 rounded-t bg-orange-500/70 hover:bg-orange-400 transition-colors" style={{ height: `${Math.max(3, ((s.conns || 0) / maxC) * 100)}%` }} />
          ))}
          {!(d?.samples || []).length && <div className="text-xs text-slate-500">Sem amostras ainda — a primeira aparece após 5 minutos no ar.</div>}
        </div>
      </Card>

      <div className="grid lg:grid-cols-2 gap-3">
        <Card className="p-5">
          <h2 className="font-mono text-sm font-semibold mb-3">Top 10 canais agora</h2>
          <div className="space-y-1.5">
            {(d?.top || []).map((c, i) => (
              <div key={i} className="flex items-center gap-2 text-sm">
                <span className="font-mono text-xs text-slate-500 w-5">{i + 1}.</span>
                <span className="flex-1 truncate">{c.name}</span>
                <span className="font-mono text-xs text-orange-300">{c.conns}</span>
              </div>
            ))}
            {!(d?.top || []).length && <div className="text-xs text-slate-500">Nenhum canal ao vivo neste momento.</div>}
          </div>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between gap-3 mb-3">
            <h2 className="font-mono text-sm font-semibold flex items-center gap-2"><ShieldAlert className="w-4 h-4 text-rose-300" />Possível compartilhamento</h2>
            <Toggle checked={lock} onChange={setLockOpt} label="Desativar linha sozinho" testid="audience-autolock-toggle" />
          </div>
          <p className="text-[11px] text-slate-500 mb-3">Linha vista em mais IPs do que o limite de conexões dela, na última hora. Aviso no Telegram 1× por linha a cada 6 h; com o botão ligado, a linha é desativada e o caso fica no log.</p>
          <div className="space-y-1.5">
            {(d?.multiip || []).map((m, i) => (
              <div key={i} className="text-sm border border-white/10 rounded-lg px-3 py-2">
                <div className="flex items-center gap-2"><b className="flex-1 truncate">{m.username}</b>
                  <span className="font-mono text-xs text-rose-300">{m.ips} IPs · limite {m.max_connections}</span></div>
                <div className="text-[11px] text-slate-500 truncate">{m.iplist}</div>
              </div>
            ))}
            {!(d?.multiip || []).length && <div className="text-xs text-slate-500">Nenhum caso detectado agora. 👍</div>}
          </div>
        </Card>
      </div>

      <Card className="p-5">
        <h2 className="font-mono text-sm font-semibold mb-3 flex items-center gap-2"><AlertTriangle className="w-4 h-4 text-amber-300" />Sem uso há 30+ dias (possível cancelamento)</h2>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2">
          {(d?.churn || []).map((c, i) => (
            <div key={i} className="text-sm border border-white/10 rounded-lg px-3 py-2 flex items-center gap-2">
              <b className="flex-1 truncate">{c.username}</b>
              <span className="text-[11px] text-slate-500">visto em {c.last_seen}</span>
            </div>
          ))}
          {!(d?.churn || []).length && <div className="text-xs text-slate-500">Todas as linhas ativas foram vistas nos últimos 30 dias.</div>}
        </div>
        {can(user, "lines") && <p className="text-[11px] text-slate-500 mt-3">Dica: linhas nessa lista são as melhores candidatas para um desconto de reativação na sua loja.</p>}
      </Card>
    </div>
  );
}
