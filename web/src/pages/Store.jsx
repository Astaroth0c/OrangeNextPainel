import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { BadgePercent, Coins, ExternalLink, Plus, QrCode, RefreshCw, ShoppingCart, Smartphone, Store as StoreIcon, Trash2, TrendingUp } from "lucide-react";
import qrcode from "qrcode-generator";
import { api, fmt } from "../api";
import { useAuth } from "../App";
import { Button, Card, CopyBtn, Field, IconBtn, Input, PageHead, Tabs, Textarea, Tip, Toggle, useToast } from "../ui";

// Loja self-service (OrangeNextPainel): a mesma página serve ao administrador (api/admin/store)
// e ao revendedor/sub-revendedor (api/reseller/store) — cada um configura a própria vitrine.
const base = (role) => (role === "admin" ? "/admin/store" : "/reseller/store");

export default function Store() {
  const { user } = useAuth();
  const apiBase = base(user?.role);
  const [sp, setSp] = useSearchParams();
  const TABS = ["settings", "prices", "orders", "report", "coupons"];
  const tab = TABS.includes(sp.get("tab")) ? sp.get("tab") : "settings";
  const setTab = (k) => { const n = new URLSearchParams(sp); n.set("tab", k); setSp(n); };
  const [s, setS] = useState(null);
  const [plans, setPlans] = useState([]);
  const [orders, setOrders] = useState([]);
  const [report, setReport] = useState(null);
  const [coupons, setCoupons] = useState([]);
  const [coupon, setCoupon] = useState({ code: "", percent: "", max_uses: "" });
  const [prices, setPrices] = useState([]);
  const [priceForm, setPriceForm] = useState({ plan_id: "", price: "" });
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  const load = () => {
    api(`${apiBase}/settings`).then((x) => setS(x.store || {})).catch((e) => toast(e.message));
    api(`${apiBase}/plans`).then(setPlans).catch(() => {});
    api(`${apiBase}/orders`).then(setOrders).catch(() => {});
    api(`${apiBase}/report`).then(setReport).catch(() => {});
    api(`${apiBase}/coupons`).then(setCoupons).catch(() => {});
    api(`${apiBase}/prices`).then(setPrices).catch(() => {});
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

  const [qrOpen, setQrOpen] = useState(false);
  const [portalOpen, setPortalOpen] = useState(false);
  useEffect(() => {
    if (sp.get("qr") === "1") setQrOpen(true);
    if (sp.get("portal") === "1") setPortalOpen(true);
  }, [sp]);
  const publicUrl = useMemo(() => {
    if (!s?.slug) return "";
    const b = (s.base || window.location.origin).replace(/\/+$/, "");
    return `${b}/loja/${s.slug}`;
  }, [s?.slug, s?.base]);
  const portalUrl = publicUrl ? publicUrl.split("/loja/")[0] + "/acesso" : "";
  const addCoupon = async () => {
    if (!coupon.code.trim() || !Number(coupon.percent)) return toast("Informe o código e o percentual");
    setSaving(true);
    try {
      await api(`${apiBase}/coupons`, { method: "POST", body: { code: coupon.code.trim(), percent: Number(coupon.percent), max_uses: Number(coupon.max_uses) || 0 } });
      setCoupon({ code: "", percent: "", max_uses: "" });
      toast("Cupom criado");
      api(`${apiBase}/coupons`).then(setCoupons).catch(() => {});
    api(`${apiBase}/prices`).then(setPrices).catch(() => {});
    } catch (e) { toast(e.message); }
    setSaving(false);
  };
  const delCoupon = async (id) => {
    try { await api(`${apiBase}/coupons/${id}`, { method: "DELETE" }); api(`${apiBase}/coupons`).then(setCoupons).catch(() => {}); }
    catch (e) { toast(e.message); }
  };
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

      <Tabs tabs={[["settings", "Configuração"], ["prices", "Preços (Pix)"], ["orders", `Pedidos${orders.length ? ` (${orders.length})` : ""}`], ["report", "Resumo"], ["coupons", `Cupons${coupons.length ? ` (${coupons.length})` : ""}`]]} value={tab} onChange={setTab} testid="store-tabs" />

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
            <Field label="Cor da marca" tip="White-label: a cor principal da vitrine, da página de renovação e do player público (ex.: #7c3aed). Vazio = laranja OrangeNext.">
              <div className="flex items-center gap-2">
                <input type="color" value={/^#[0-9a-fA-F]{6}$/.test(s.brand_color) ? s.brand_color : "#f97316"} onChange={(e) => set("brand_color", e.target.value)}
                  className="w-10 h-10 rounded-lg border border-white/10 bg-transparent cursor-pointer" data-testid="store-brand-color" />
                <Input value={s.brand_color || ""} onChange={(e) => set("brand_color", e.target.value)} placeholder="#f97316" />
              </div>
            </Field>
            {publicUrl && (
              <Field label="Link da loja" tip="Este é o endereço que você divulga para os clientes. O link só funciona com a loja ativa.">
                <div className="flex items-center gap-2">
                  <Input readOnly value={publicUrl} data-testid="store-url" />
                  <CopyBtn text={publicUrl} what="Link da loja" testid="store-copy" />
                  <IconBtn icon={QrCode} title="Mostrar QR Code da vitrine para o cliente escanear" onClick={() => setQrOpen(true)} testid="store-qr" />
                  <a href={publicUrl} target="_blank" rel="noopener" className="shrink-0 p-2 rounded-md border border-white/10 text-slate-400 hover:text-orange-300" title="Abrir a loja em uma nova aba" data-testid="store-open">
                    <ExternalLink className="w-4 h-4" />
                  </a>
                </div>
              </Field>
            )}
            {portalUrl && (
              <Field label="Portal do cliente (Meu Acesso)" tip="Página pública onde o cliente entra com o usuário e a senha da linha e vê validade, pacote, conexões e renova. Envie este link no WhatsApp do cliente ou cole na bio do seu suporte.">
                <div className="flex items-center gap-2">
                  <Input readOnly value={portalUrl} data-testid="store-portal-url" />
                  <CopyBtn text={portalUrl} what="Link do portal do cliente" testid="store-portal-copy" />
                  <IconBtn icon={QrCode} title="Mostrar QR Code do portal do cliente" onClick={() => setPortalOpen(true)} testid="store-portal-btn" />
                  <a href={portalUrl} target="_blank" rel="noopener" className="shrink-0 p-2 rounded-md border border-white/10 text-slate-400 hover:text-orange-300" title="Abrir o portal do cliente em uma nova aba" data-testid="store-portal-open">
                    <ExternalLink className="w-4 h-4" />
                  </a>
                </div>
              </Field>
            )}
            <Field label="Valor do crédito (R$)" tip="Venda por crédito: todo pacote do catálogo sem preço próprio na aba Preços (Pix) sai por (custo em créditos × este valor) e o cliente paga no Pix da sua vitrine. Cada venda debita o crédito do seu saldo — o estoque de acessos que você comprou. Deixe vazio para vender só os planos com preço explícito.">
              <div className="flex items-center gap-2">
                <Input inputMode="decimal" value={s.credit_price_cents ? (s.credit_price_cents / 100).toFixed(2) : ""} onChange={(e) => { const v = e.target.value.replace(",", "."); const c = Math.round(parseFloat(v || "0") * 100); set("credit_price_cents", isNaN(c) || c <= 0 ? 0 : c); }} placeholder="Ex.: 60.00 (1 crédito = R$ 60)" data-testid="store-credit-price" />
              </div>
            </Field>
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

      {qrOpen && publicUrl && (
        <div className="fixed inset-0 bg-black/70 z-50 grid place-items-center p-4" onClick={() => setQrOpen(false)}>
          <Card className="max-w-xs w-full text-center space-y-3" onClick={(e) => e.stopPropagation()} data-testid="store-qr-modal">
            <h2 className="text-sm font-semibold text-slate-200">Tela de pacotes para o cliente</h2>
            <div className="bg-white rounded-lg p-3 inline-block" data-testid="store-qr-img">
              {(() => { try { const q = qrcode(0, "M"); q.addData(publicUrl); q.make(); return <span dangerouslySetInnerHTML={{ __html: q.createSvgTag({ cellSize: 4, margin: 0 }) }} />; } catch { return null; } })()}
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">Cliente escaneia, escolhe o pacote e paga no Pix — a linha nasce na hora e o crédito é debitado do seu saldo.</p>
            <div className="flex justify-center gap-2">
              <CopyBtn text={publicUrl} what="Link da loja" />
              <Button variant="ghost" onClick={() => setQrOpen(false)}>Fechar</Button>
            </div>
          </Card>
        </div>
      )}

      {portalOpen && portalUrl && (
        <div className="fixed inset-0 bg-black/70 z-50 grid place-items-center p-4" onClick={() => setPortalOpen(false)}>
          <Card className="max-w-xs w-full text-center space-y-3" onClick={(e) => e.stopPropagation()} data-testid="store-portal-modal">
            <h2 className="text-sm font-semibold text-slate-200 flex items-center justify-center gap-2"><Smartphone className="w-4 h-4 text-orange-400" /> Portal do cliente — Meu Acesso</h2>
            <div className="bg-white rounded-lg p-3 inline-block" data-testid="store-portal-qr">
              {(() => { try { const q = qrcode(0, "M"); q.addData(portalUrl); q.make(); return <span dangerouslySetInnerHTML={{ __html: q.createSvgTag({ cellSize: 4, margin: 0 }) }} />; } catch { return null; } })()}
            </div>
            <p className="text-xs text-slate-400 leading-relaxed">O cliente escaneia (ou abre o link), entra com o usuário e a senha da linha e vê validade, pacote e conexões — e renova sozinho pelo Pix, sem te chamar.</p>
            <div className="flex justify-center gap-2">
              <CopyBtn text={portalUrl} what="Link do portal do cliente" />
              <Button variant="ghost" onClick={() => setPortalOpen(false)}>Fechar</Button>
            </div>
          </Card>
        </div>
      )}

      {tab === "prices" && (
        <div className="grid lg:grid-cols-2 gap-4">
          <Card className="space-y-3">
            <h2 className="text-sm font-semibold text-slate-200 flex items-center gap-2">
              <Coins className="w-4 h-4 text-orange-400" /> Preço de venda por plano
              <Tip text="Defina em reais (R$) o preço de cada plano da vitrine. Com o Pix configurado em Pagamentos, o cliente paga o QR e a linha é liberada automaticamente. Sem preço, a vitrine continua cobrando em créditos." />
            </h2>
            <Field label="Plano" tip="Escolha o pacote oferecido na loja que terá preço em reais.">
              <select className="w-full bg-black/30 border border-white/10 rounded-md px-2.5 py-1.5 text-sm" value={priceForm.plan_id} onChange={(e) => setPriceForm((o) => ({ ...o, plan_id: e.target.value }))} data-testid="price-plan">
                <option value="">Selecione o plano…</option>
                {plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </Field>
            <Field label="Preço (R$)" tip="Valor cobrado do cliente final, em reais. Ex.: 19.90">
              <Input value={priceForm.price} onChange={(e) => setPriceForm((o) => ({ ...o, price: e.target.value }))} placeholder="19.90" data-testid="price-value" />
            </Field>
            <Button icon={Plus} onClick={async () => {
              const cents = Math.round(parseFloat(String(priceForm.price).replace(",", ".")) * 100 || 0);
              if (!priceForm.plan_id || cents <= 0) return toast("Escolha o plano e informe um preço maior que zero");
              try { await api(`${apiBase}/prices`, { method: "POST", body: { plan_id: Number(priceForm.plan_id), price_cents: cents, active: true } }); setPriceForm({ plan_id: "", price: "" }); load(); } catch (e) { toast(e.message); }
            }} data-testid="price-save">Definir preço</Button>
          </Card>
          <Card className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="price-list">
              <thead><tr className="text-left text-xs text-slate-500 border-b border-white/10">
                <th className="py-2 pr-4 font-medium">Plano</th><th className="py-2 pr-4 font-medium">Preço</th><th className="py-2 font-medium"></th>
              </tr></thead>
              <tbody>
                {prices.length === 0 && <tr><td colSpan={3} className="py-6 text-center text-slate-500">Nenhum preço definido: a loja continua cobrando em créditos.</td></tr>}
                {prices.map((p) => (
                  <tr key={p.id} className="border-b border-white/5">
                    <td className="py-2 pr-4 text-slate-200">{p.name}</td>
                    <td className="py-2 pr-4 text-orange-300 font-semibold">{fmt.brl(p.price_cents)}</td>
                    <td className="py-2 text-right"><IconBtn icon={Trash2} title="Remover este preço (o plano volta a cobrar em créditos)" data-testid={`price-del-${p.id}`} onClick={async () => { try { await api(`${apiBase}/prices/${p.id}`, { method: "DELETE" }); load(); } catch (e) { toast(e.message); } }} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </div>
      )}

      {tab === "report" && (
        <div className="space-y-4" data-testid="store-report">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Card className="p-4"><div className="text-[11px] uppercase tracking-wider text-slate-500">Pedidos · hoje</div>
              <div className="font-mono text-2xl font-bold mt-2 text-orange-300" data-testid="report-today">{report?.totals?.today ?? 0}</div>
              <div className="text-[11px] text-slate-500 mt-0.5">{fmt.credits(report?.totals?.credits_today ?? 0)} créditos</div></Card>
            <Card className="p-4"><div className="text-[11px] uppercase tracking-wider text-slate-500">Pedidos · 7 dias</div>
              <div className="font-mono text-2xl font-bold mt-2 text-slate-100">{report?.totals?.d7 ?? 0}</div>
              <div className="text-[11px] text-slate-500 mt-0.5">{fmt.credits(report?.totals?.credits_d7 ?? 0)} créditos</div></Card>
            <Card className="p-4"><div className="text-[11px] uppercase tracking-wider text-slate-500">Pedidos · 30 dias</div>
              <div className="font-mono text-2xl font-bold mt-2 text-slate-100">{report?.totals?.d30 ?? 0}</div>
              <div className="text-[11px] text-slate-500 mt-0.5">{fmt.credits(report?.totals?.credits_d30 ?? 0)} créditos</div></Card>
            <Card className="p-4"><div className="text-[11px] uppercase tracking-wider text-slate-500">Total · todos os pedidos</div>
              <div className="font-mono text-2xl font-bold mt-2 text-emerald-300" data-testid="report-total">{report?.totals?.orders ?? 0}</div>
              <div className="text-[11px] text-slate-500 mt-0.5">{fmt.credits(report?.totals?.credits ?? 0)} créditos</div></Card>
          </div>
          <Card className="p-4">
            <h2 className="text-sm font-semibold text-slate-200 flex items-center gap-2 mb-3"><TrendingUp className="w-4 h-4 text-orange-400" /> Por plano</h2>
            <table className="w-full text-sm" data-testid="store-report-plans">
              <thead><tr className="text-left text-xs text-slate-500 border-b border-white/10">
                <th className="py-2 pr-4 font-medium">Plano</th><th className="py-2 pr-4 font-medium">Pedidos</th><th className="py-2 font-medium">Créditos</th>
              </tr></thead>
              <tbody>
                {(!report?.by_plan || report.by_plan.length === 0) && <tr><td colSpan={3} className="py-4 text-center text-slate-500">Sem pedidos ainda.</td></tr>}
                {(report?.by_plan || []).map((r, i) => (
                  <tr key={i} className="border-b border-white/5">
                    <td className="py-2 pr-4 text-slate-200">{r.plan || "—"}</td>
                    <td className="py-2 pr-4 font-mono">{r.orders}</td>
                    <td className="py-2 font-mono text-slate-400">{fmt.credits(r.credits)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </div>
      )}

      {tab === "coupons" && (
        <div className="space-y-4" data-testid="store-coupons">
          <Card className="p-4 space-y-3">
            <h2 className="text-sm font-semibold text-slate-200 flex items-center gap-2">
              <BadgePercent className="w-4 h-4 text-orange-400" /> Criar cupom
              <Tip text="Desconto em porcentagem aplicado ao custo do plano quando o cliente informa o código na loja. Você recebe o valor com desconto debitado dos seus créditos." />
            </h2>
            <div className="grid sm:grid-cols-4 gap-3">
              <Field label="Código" tip="O que o cliente digita na loja (letras, números, hífen e underline).">
                <Input value={coupon.code} onChange={(e) => setCoupon((o) => ({ ...o, code: e.target.value.toUpperCase() }))} placeholder="BEMVINDO10" data-testid="coupon-code" />
              </Field>
              <Field label="Desconto (%)" tip="Percentual de desconto sobre o custo do plano (1 a 100).">
                <Input type="number" min="1" max="100" value={coupon.percent} onChange={(e) => setCoupon((o) => ({ ...o, percent: e.target.value }))} placeholder="10" data-testid="coupon-percent" />
              </Field>
              <Field label="Limite de usos" tip="Quantas vezes o cupom pode ser usado. Deixe vazio ou 0 para ilimitado.">
                <Input type="number" min="0" value={coupon.max_uses} onChange={(e) => setCoupon((o) => ({ ...o, max_uses: e.target.value }))} placeholder="0 = ilimitado" data-testid="coupon-max" />
              </Field>
              <div className="flex items-end"><Button variant="primary" onClick={addCoupon} loading={saving} testid="coupon-add"><Plus className="w-4 h-4" /> Criar</Button></div>
            </div>
          </Card>
          <Card className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="coupon-list">
              <thead><tr className="text-left text-xs text-slate-500 border-b border-white/10">
                <th className="py-2 pr-4 font-medium">Código</th><th className="py-2 pr-4 font-medium">Desconto</th>
                <th className="py-2 pr-4 font-medium">Usos</th><th className="py-2 font-medium"></th>
              </tr></thead>
              <tbody>
                {coupons.length === 0 && <tr><td colSpan={4} className="py-4 text-center text-slate-500">Nenhum cupom ainda.</td></tr>}
                {coupons.map((c) => (
                  <tr key={c.id} className="border-b border-white/5">
                    <td className="py-2 pr-4 font-mono text-orange-300">{c.code}</td>
                    <td className="py-2 pr-4">-{c.percent}%</td>
                    <td className="py-2 pr-4 font-mono">{c.uses}{c.max_uses ? ` / ${c.max_uses}` : ""}</td>
                    <td className="py-2 text-right"><IconBtn icon={Trash2} title="Excluir cupom" onClick={() => delCoupon(c.id)} testid={`coupon-del-${c.id}`} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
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
                <th className="py-2 pr-4 font-medium">Status</th>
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
                  <td className="py-2 pr-4 text-xs">{o.status === "pending" ? <span className="text-amber-300">⏳ aguardando Pix</span> : o.status === "cancelled" ? <span className="text-rose-400">cancelado</span> : <span className="text-emerald-400">ok</span>}</td>
                  <td className="py-2 text-slate-400">{o.amount_cents ? fmt.brl(o.amount_cents) : `${fmt.credits(o.cost)} créditos`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
