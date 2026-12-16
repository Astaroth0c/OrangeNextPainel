import { useEffect, useState } from "react";
import { Globe, Save, Send } from "lucide-react";
import { api } from "../../api";
import { Button, Card, Field, Input, Toggle, useToast } from "../../ui";
import { CardHead } from "./bits";

const EVENT_LABELS = [
  ["store_order", "Pedido na loja"],
  ["store_out_of_stock", "Venda paga sem estoque"],
  ["reseller_created", "Novo revendedor"],
  ["low_stock", "Estoque de créditos baixo"],
];

// Webhook de eventos do negócio (OrangeNextPainel): além do Telegram, cada evento pode
// ir para uma URL sua (gateway de WhatsApp, n8n, Make…), com o segredo no header
// X-NexPanel-Secret para o receptor validar a origem.
export function WebhookCard() {
  const toast = useToast();
  const [c, setC] = useState(null);
  const [busy, setBusy] = useState("");
  const [test, setTest] = useState(null);
  const load = () => api("/admin/notify").then((x) => { setC(x); setTest(null); }).catch((e) => toast(e.message, "err"));
  useEffect(() => { load(); }, []);
  if (!c) return null;
  const set = (k, v) => setC((o) => ({ ...o, [k]: v }));
  const setEv = (k, v) => setC((o) => ({ ...o, events: { ...o.events, [k]: v } }));
  const save = () => {
    setBusy("save");
    api("/admin/notify", { method: "PUT", body: c }).then(() => { toast("Webhook salvo"); load(); })
      .catch((e) => toast(e.message, "err")).finally(() => setBusy(""));
  };
  const run = () => {
    setBusy("test");
    api("/admin/notify/test", { method: "POST", body: {} }).then((r) => {
      setTest(r);
      toast(r.ok ? "Evento de teste entregue (veja o log abaixo)" : `Falhou: ${r.error}`, r.ok ? "ok" : "err");
    }).catch((e) => toast(e.message, "err")).finally(() => setBusy(""));
  };
  return (
    <Card data-testid="hook-card">
      <CardHead icon={Globe} title="Webhook de eventos (WhatsApp e outros)" sub="Envia os eventos do negócio para a sua URL — gateway de WhatsApp, n8n, Make ou qualquer sistema que receba POST" />
      <div className="p-5 space-y-4">
        <div className="flex items-center gap-3">
          <Toggle checked={c.enabled} onChange={(v) => set("enabled", v)} label="Enviar eventos ao webhook" testid="hook-enabled" />
        </div>
        <Field label="URL do webhook" hint="POST em JSON: {event, text, data, at}. Funciona com CallMeBot, Z-API, n8n, Make etc.">
          <Input value={c.url} onChange={(e) => set("url", e.target.value)} placeholder="https://…" data-testid="hook-url" />
        </Field>
        <Field label="Segredo (opcional)" hint="Enviado no header X-NexPanel-Secret; use para validar que o POST veio do seu painel.">
          <Input type="password" autoComplete="off" value={c.secret} onChange={(e) => set("secret", e.target.value)} data-testid="hook-secret" />
        </Field>
        <Field label="Eventos">
          <div className="grid sm:grid-cols-2 gap-2">
            {EVENT_LABELS.map(([k, label]) => (
              <label key={k} className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer" data-testid={`hook-ev-${k}`}>
                <input type="checkbox" className="accent-orange-500" checked={c.events[k] !== false} onChange={(e) => setEv(k, e.target.checked)} data-testid={`hook-ev-${k}-chk`} />
                {label}
              </label>
            ))}
          </div>
        </Field>
        <Field label="Aviso de estoque baixo (créditos)" hint="Dispara o evento low_stock quando seu saldo fica abaixo deste número (no máximo 1 aviso a cada 6 h). 0 desliga.">
          <Input type="number" min={0} max={1000} value={c.low_stock_credits} onChange={(e) => set("low_stock_credits", Number(e.target.value))} className="w-24 h-8 text-xs" data-testid="hook-low-stock" />
        </Field>
        <div className="flex items-center gap-2">
          <Button icon={Save} loading={busy === "save"} onClick={save} data-testid="hook-save">Salvar</Button>
          <Button icon={Send} loading={busy === "test"} onClick={run} data-testid="hook-test">Enviar teste</Button>
        </div>
        {test && !test.ok && <p className="text-[11px] text-rose-300" data-testid="hook-test-err">{test.error}</p>}
        <p className="text-[11px] text-slate-500" data-testid="hook-hint">Entregas e erros aparecem no log de mensagens ao lado (tipo “webhook:…”).</p>
      </div>
    </Card>
  );
}
