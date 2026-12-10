import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ExternalLink, RefreshCw, ShoppingCart, Store as StoreIcon } from "lucide-react";
import { api, fmt } from "../api";
import { useAuth } from "../App";
import { Button, Card, CopyBtn, Field, Input, PageHead, Tabs, Textarea, Tip, Toggle, useToast } from "../ui";

// Loja self-service (OrangeNextPainel): a mesma página serve ao administrador (api/admin/store)
// e ao revendedor/sub-revendedor (api/reseller/store) — cada um configura a própria vitrine.
const base = (role) => (role === "admin" ? "/admin/store" : "/reseller/store");

export default function Store() {
  const { user } = useAuth();
  const apiBase = base(user?.role);
  const [sp] = useSearchParams();
  const [tab, setTab] = useState(sp.get("tab") === "orders" ? "orders" : "settings");
  const [s, setS] = useState(null);
  const [plans, setPlans] = useState([]);
  const [orders, setOrders] = useState([]);
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  const load = () => {
    api(`${apiBase}/settings`).then((x) => setS(x.store || {})).catch((e) => toast(e.message));
    api(`${apiBase}/plans`).then(setPlans).catch(() => {});
    api(`${apiBase}/orders`).then(setOrders).catch(() => {});
  };
  useEffect(load, [apiBase]);
  const set = (k, v) => setS((o) => ({ ...o, [k]: v }));

  const save = async () => {
    setSaving(true);
    try {
      const x = await api(`${apiBase}/settings`, { method: "POST", body: s });
      setS(x.store || s);
      toast("Loja salva com sucesso");
    } catch (e) { toast(e.message); }
    setSaving(false);
  };

  const publicUrl = useMemo(() => {
    if (!s?.slug) return "";
    const b = (s.base || window.location.origin).replace(/\/+$/, "");
    return `${b}/loja/${s.slug}`;
  }, [s?.slug, s?.base]);
  const chosen = new Set((s?.plan_ids || []).map(Number));
  const togglePlan = (id) => set("plan_ids", chosen.has(id) ? [...chosen].filter((x) => x !== id) : [...chosen, id]);

  if (!s) return <div className="p-6 text-sm text-slate-500" data-testid="store-page">Carregando…</div>;

  return (
    <div className="space-y-4" data-testid="store-page">
      <PageHead
        title="Loja"
        sub="Vitrine pública para vender pacotes por um link: o cliente escolhe o plano e a linha é criada na hora, debitando os seus créditos."
      >
        <Button onClick={load} testid="store-reload"><RefreshCw className="w-4 h-4" /> Recarregar</Button>
        <Button variant="primary" onClick={save} loading={saving} testid="store-save">Salvar</Button>
      </PageHead>

      <Tabs tabs={[["settings", "Configuração"], ["orders", `Pedidos${orders.length ? ` (${orders.length})` : ""}`]]} value={tab} onChange={setTab} testid="store-tabs" />

      {tab === "settings" && (
        <div className="grid lg:grid-cols-2 gap-4">
          <Card className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-slate-200 flex items-center gap-2"><StoreIcon className="w-4 h-4 text-orange-400" /> Vitrine</h2>
              <span className="flex items-center gap-2 text-xs text-slate-400">
                Ativa
                <Tip text="Com a loja ativa, qualquer pessoa com o link pode fazer um pedido. Desligue para esconder a vitrine do ar sem apagar a configuração." />
                <Toggle checked={!!s.enabled} onChange={(v) => set("enabled", v)} testid="store-enabled" />
              </span>
            </div>
            <Field label="Nome da loja" tip="Aparece no topo da página da loja. Se ficar vazio, usa-se apenas o endereço do painel.">
              <Input value={s.name || ""} onChange={(e) => set("name", e.target.value)} placeholder="Ex.: TV Plus Store" data-testid="store-name" />
            </Field>
            <Field label="Endereço (slug)" tip="Parte final do link da loja: use letras minúsculas, números e hífen (ex.: loja-tvplus). O cliente acessa …/loja/este-endereço.">
              <Input value={s.slug || ""} onChange={(e) => set("slug", e.target.value)} placeholder="ex.: loja-tvplus" data-testid="store-slug" />
            </Field>
            <Field label="Mensagem de boas-vindas" tip="Texto curto exibido abaixo do nome, para apresentar a loja ou explicar como comprar.">
              <Textarea value={s.message || ""} onChange={(e) => set("message", e.target.value)} placeholder="Ex.: Escolha seu plano e receba seu acesso na hora!" data-testid="store-message" />
            </Field>
            <Field label="Logo (URL da imagem)" tip="Endereço de uma imagem (PNG/SVG) para o topo da loja. Deixe vazio para usar o símbolo padrão.">
              <Input value={s.logo || ""} onChange={(e) => set("logo", e.target.value)} placeholder="https://…/logo.png" data-testid="store-logo" />
            </Field>
            {publicUrl && (
              <Field label="Link da loja" tip="Este é o endereço que você divulga para os clientes. O link só funciona com a loja ativa.">
                <div className="flex items-center gap-2">
                  <Input readOnly value={publicUrl} data-testid="store-url" />
                  <CopyBtn text={publicUrl} what="Link da loja" testid="store-copy" />
                  <a href={publicUrl} target="_blank" rel="noopener" className="shrink-0 p-2 rounded-md border border-white/10 text-slate-400 hover:text-orange-300" title="Abrir a loja em uma nova aba" data-testid="store-open">
                    <ExternalLink className="w-4 h-4" />
                  </a>
                </div>
              </Field>
            )}
          </Card>

          <Card className="space-y-3">
            <h2 className="text-sm font-semibold text-slate-200 flex items-center gap-2">
              <ShoppingCart className="w-4 h-4 text-orange-400" /> Planos oferecidos
              <Tip text="Escolha quais pacotes aparecem na loja. Quando um cliente contrata, a linha é criada com o pacote escolhido e o custo em créditos é debitado de você." />
            </h2>
            {plans.length === 0 && <p className="text-xs text-slate-500">Nenhum pacote disponível: crie pacotes primeiro (menu Pacotes).</p>}
            <div className="space-y-2 max-h-96 overflow-auto pr-1" data-testid="store-plans">
              {plans.map((p) => (
                <label key={p.id} className="flex items-center gap-3 p-2.5 rounded-md border border-white/10 hover:border-orange-500/40 cursor-pointer" title="Marcar para oferecer este plano na loja">
                  <input type="checkbox" className="accent-orange-500" checked={chosen.has(Number(p.id))} onChange={() => togglePlan(Number(p.id))} data-testid={`store-plan-${p.id}`} />
                  <span className="flex-1 text-sm text-slate-200">{p.name}</span>
                  <span className="text-xs text-slate-500 text-right" title="Duração e custo em créditos do plano">{p.duration_days} dias · {fmt.credits(p.credit_cost)} créditos</span>
                </label>
              ))}
            </div>
            <p className="text-xs text-slate-500">Dica: o preço exibido ao cliente é o custo do plano em créditos — cada pedido debita esses créditos da sua conta.</p>
          </Card>
        </div>
      )}

      {tab === "orders" && (
        <Card className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="store-orders">
            <thead>
              <tr className="text-left text-xs text-slate-500 border-b border-white/10">
                <th className="py-2 pr-4 font-medium">Data</th>
                <th className="py-2 pr-4 font-medium">Cliente</th>
                <th className="py-2 pr-4 font-medium">Contato</th>
                <th className="py-2 pr-4 font-medium">Plano</th>
                <th className="py-2 pr-4 font-medium">Linha criada</th>
                <th className="py-2 font-medium">Custo</th>
              </tr>
            </thead>
            <tbody>
              {orders.length === 0 && <tr><td colSpan={6} className="py-6 text-center text-slate-500">Nenhum pedido ainda: divulgue o link da loja para começar a vender.</td></tr>}
              {orders.map((o) => (
                <tr key={o.id} className="border-b border-white/5">
                  <td className="py-2 pr-4 text-slate-400 whitespace-nowrap">{fmt.dateTime(o.created_at)}</td>
                  <td className="py-2 pr-4 text-slate-200">{o.customer_name || "—"}</td>
                  <td className="py-2 pr-4 text-slate-400">{o.customer_contact || "—"}</td>
                  <td className="py-2 pr-4 text-slate-200">{o.plan_name || "—"}</td>
                  <td className="py-2 pr-4 font-mono text-xs text-orange-300">{o.line_username || "—"}</td>
                  <td className="py-2 text-slate-400">{fmt.credits(o.cost)} créditos</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
