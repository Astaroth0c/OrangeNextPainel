import { useEffect, useState } from "react";
import { BadgeCheck, CreditCard, Landmark, ListChecks, Package, QrCode, RefreshCw, Smartphone, Trash2, Wallet } from "lucide-react";
import { api, fmt } from "../api";
import { useAuth } from "../App";
import { useUrlTab } from "../urlAction";
import { Button, Card, CopyBtn, Field, IconBtn, Input, PageHead, Select, Tabs, Tip, Toggle, useToast } from "../ui";

// Pagamentos (OrangeNextPainel): configuração do Pix por dono (gateway escolhido), cobranças,
// pacotes de créditos para revenda e compras. A mesma página serve ao administrador
// (api/admin/...) e ao revendedor/sub-revendedor (api/reseller/...).
const base = (role) => (role === "admin" ? "/admin" : "/reseller");

export default function Payments() {
  const { user } = useAuth();
  const apiBase = base(user?.role);
  const [tab, setTab] = useUrlTab("tab", ["pix", "renew", "packs", "purchases", "apps", "resumo"], "pix");
  const [cfg, setCfg] = useState(null);
  const [charges, setCharges] = useState([]);
  const [packs, setPacks] = useState([]);
  const [purchases, setPurchases] = useState([]);
  const [renews, setRens] = useState([]);
  const [apps, setApps] = useState([]);
  const [rev, setRev] = useState([]);
  const [appForm, setAppForm] = useState({ name: "", url: "", notes: "" });
  const [packForm, setPackForm] = useState({ name: "", credits: "", price: "" });
  const toast = useToast();
  const isAdmin = user?.role === "admin";

  const load = () => {
    api(`${apiBase}/payments/settings`).then(setCfg).catch((e) => toast(e.message));
    api(`${apiBase}/payments/charges`).then(setCharges).catch(() => {});
    api(`${apiBase}/payments/revenue`).then(setRev).catch(() => {});
    api(`${apiBase}/packs/packs`).then(setPacks).catch(() => {});
    api(`${apiBase}/packs/purchases`).then(setPurchases).catch(() => {});
    api(`${apiBase}/renew`).then(setRens).catch(() => {});
    if (isAdmin) api("/admin/player/apps").then(setApps).catch(() => {});
  };
  useEffect(load, [apiBase]);

  const set = (k, v) => setCfg((o) => ({ ...o, [k]: v }));
  const save = async () => {
    try {
      await api(`${apiBase}/payments/settings`, { method: "POST", body: cfg });
      toast("Configuração de pagamento salva");
      load();
    } catch (e) { toast(e.message); }
  };

  const brl = (c) => fmt.brl(c);
  const statusChip = (s) => s === "paid" ? <span className="text-emerald-400 text-xs">pago</span>
    : s === "pending" ? <span className="text-amber-300 text-xs">pendente</span>
    : s === "expired" ? <span className="text-slate-500 text-xs">expirado</span>
    : <span className="text-rose-400 text-xs">cancelado</span>;

  return (
    <div className="space-y-4">
      <PageHead title="Pagamentos" icon={Wallet}
        desc="Receba por Pix na sua loja e venda pacotes de créditos aos seus revendedores. Escolha o gateway, configure e acompanhe as cobranças."
        actions={<Button icon={BadgeCheck} onClick={save} data-testid="pay-save">Salvar</Button>} />

      <Tabs tabs={[["pix", "Pix"], ["renew", "Renovação"], ["packs", "Pacotes de créditos"], ["purchases", "Compras"], ["resumo", "Resumo"], ...(isAdmin ? [["apps", "Apps (APK)"]] : [])]} value={tab} onChange={setTab} testid="pay-tabs" />

      {tab === "pix" && cfg && (
        <div className="grid lg:grid-cols-2 gap-4">
          <Card className="space-y-4">
            <h2 className="text-sm font-semibold text-slate-200 flex items-center gap-2"><Landmark className="w-4 h-4 text-orange-400" /> Gateway de pagamento
              <Tip text="Como o dinheiro chega até você. Mercado Pago confirma sozinho (webhook); a chave estática gera o QR Pix para você confirmar manualmente após ver o dinheiro cair." />
            </h2>
            <Field label="Gateway" tip="Mercado Pago: automático (taxa por Pix recebido). Estático: usa a sua chave Pix e você confirma cada pagamento manualmente. Nenhum: desliga o Pix.">
              <Select value={cfg.gateway || "none"} onChange={(e) => set("gateway", e.target.value)} data-testid="pay-gateway"
                options={[["none", "Nenhum (sem Pix)"], ["mercadopago", "Mercado Pago (automático)"], ["static", "Chave Pix estática (confirmação manual)"]]} />
            </Field>
            {cfg.gateway === "mercadopago" && (
              <Field label="Token de acesso do Mercado Pago" tip="Crie em mercadopago.com > Suas integrações > Credenciais de produção (token de produção). Fica guardado em segredo no painel.">
                <Input type="password" value={cfg.mp_token || ""} onChange={(e) => set("mp_token", e.target.value)} placeholder="APP_USR-…" data-testid="pay-mp-token" />
              </Field>
            )}
            {cfg.gateway === "static" && (
              <>
                <Field label="Sua chave Pix" tip="A chave que recebe o dinheiro (CPF, CNPJ, e-mail, telefone ou aleatória). Ela entra no QR Code gerado pelo painel.">
                  <Input value={cfg.static_key || ""} onChange={(e) => set("static_key", e.target.value)} placeholder="sua-chave-pix" data-testid="pay-static-key" />
                </Field>
                <Field label="Nome do recebedor" tip="Aparece no comprovante de quem paga (máx. 25 caracteres).">
                  <Input value={cfg.static_name || ""} onChange={(e) => set("static_name", e.target.value)} placeholder="Seu Nome" data-testid="pay-static-name" />
                </Field>
                <Field label="Cidade do recebedor" tip="Cidade da conta Pix (máx. 15 caracteres).">
                  <Input value={cfg.static_city || ""} onChange={(e) => set("static_city", e.target.value)} placeholder="Sao Paulo" data-testid="pay-static-city" />
                </Field>
              </>
            )}
            <div className="flex items-center gap-2 text-xs text-slate-400">
              Segurar linha até pagar
              <Tip text="Ligado: o cliente só recebe o acesso depois de pagar o Pix (recomendado). Desligado: a linha é criada na hora, como no modo sem Pix." />
              <Toggle checked={cfg.pix_hold !== false} onChange={(v) => set("pix_hold", v)} testid="pay-hold" />
            </div>
            {cfg.webhook_url && cfg.gateway === "mercadopago" && (
              <Field label="URL de notificação (webhook)" tip="Cadastre este endereço no Mercado Pago (Suas integrações > Webhooks > Notificações de pagamento). Ele recebe a confirmação automática.">
                <div className="flex items-center gap-2">
                  <Input readOnly value={cfg.webhook_url} data-testid="pay-webhook" />
                  <CopyBtn text={cfg.webhook_url} what="URL de webhook" testid="pay-webhook-copy" />
                </div>
              </Field>
            )}
            <Button icon={BadgeCheck} onClick={save} data-testid="pay-save2">Salvar configuração</Button>
          </Card>

          <Card className="overflow-x-auto">
            <h2 className="text-sm font-semibold text-slate-200 flex items-center gap-2 mb-2"><QrCode className="w-4 h-4 text-orange-400" /> Cobranças recentes
              <Tip text="Últimas cobranças Pix geradas pelas suas vendas (loja, pacotes e player). Em cobranças estáticas pendentes, use Confirmar para liberar após ver o pagamento." />
            </h2>
            <table className="w-full text-sm" data-testid="pay-charges">
              <thead><tr className="text-left text-xs text-slate-500 border-b border-white/10">
                <th className="py-2 pr-4 font-medium">Quando</th><th className="py-2 pr-4 font-medium">Tipo</th>
                <th className="py-2 pr-4 font-medium">Valor</th><th className="py-2 pr-4 font-medium">Status</th><th className="py-2 font-medium"></th>
              </tr></thead>
              <tbody>
                {charges.length === 0 && <tr><td colSpan={5} className="py-6 text-center text-slate-500">Nenhuma cobrança ainda.</td></tr>}
                {charges.map((c) => (
                  <tr key={c.id} className="border-b border-white/5">
                    <td className="py-2 pr-4 text-slate-400 whitespace-nowrap">{fmt.dateTime(c.created_at)}</td>
                    <td className="py-2 pr-4 text-slate-200">{{ store_order: "Loja", credit_pack: "Créditos", player_license: "Player" }[c.kind] || c.kind}</td>
                    <td className="py-2 pr-4 text-orange-300 font-semibold">{brl(c.amount_cents)}</td>
                    <td className="py-2 pr-4">{statusChip(c.status)}</td>
                    <td className="py-2 text-right">
                      {c.status === "pending" && cfg?.gateway === "static" && (
                        <Button icon={ListChecks} onClick={async () => { try { await api(`${apiBase}/payments/charges/${c.id}/confirm`, { method: "POST" }); load(); } catch (e) { toast(e.message); } }} data-testid={`pay-confirm-${c.id}`}>Confirmar</Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </div>
      )}

      {tab === "renew" && <RenewTab apiBase={apiBase} rows={renews} isAdmin={isAdmin} reload={load} />}

      {tab === "resumo" && <RevenueTab rows={rev} />}

      {tab === "apps" && <AppsTab apps={apps} form={appForm} setForm={setAppForm} reload={load} />}

      {tab === "packs" && (
        <div className="grid lg:grid-cols-2 gap-4">
          <Card className="space-y-3">
            <h2 className="text-sm font-semibold text-slate-200 flex items-center gap-2"><Package className="w-4 h-4 text-orange-400" /> Criar pacote
              <Tip text="Pacotes de créditos que apenas os seus revendedores diretos podem comprar, pagando o Pix da sua conta. Os créditos saem do seu saldo e entram no comprador." />
            </h2>
            <Field label="Nome" tip="Exibido ao revendedor na compra. Ex.: Pacote 100 créditos.">
              <Input value={packForm.name} onChange={(e) => setPackForm((o) => ({ ...o, name: e.target.value }))} data-testid="pack-name" />
            </Field>
            <Field label="Créditos" tip="Quantidade de créditos que o comprador recebe.">
              <Input value={packForm.credits} onChange={(e) => setPackForm((o) => ({ ...o, credits: e.target.value }))} data-testid="pack-credits" />
            </Field>
            <Field label="Preço (R$)" tip="Valor do Pix que o revendedor paga. Ex.: 150.00">
              <Input value={packForm.price} onChange={(e) => setPackForm((o) => ({ ...o, price: e.target.value }))} data-testid="pack-price" />
            </Field>
            <Button icon={Package} onClick={async () => {
              const credits = parseInt(packForm.credits, 10) || 0;
              const cents = Math.round(parseFloat(String(packForm.price).replace(",", ".")) * 100 || 0);
              if (credits <= 0 || cents <= 0) return toast("Informe créditos e preço maiores que zero");
              try { await api(`${apiBase}/packs/packs`, { method: "POST", body: { name: packForm.name, credits, price_cents: cents } }); setPackForm({ name: "", credits: "", price: "" }); load(); } catch (e) { toast(e.message); }
            }} data-testid="pack-save">Criar pacote</Button>
          </Card>
          <Card className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="pack-list">
              <thead><tr className="text-left text-xs text-slate-500 border-b border-white/10">
                <th className="py-2 pr-4 font-medium">Pacote</th><th className="py-2 pr-4 font-medium">Créditos</th>
                <th className="py-2 pr-4 font-medium">Preço</th><th className="py-2 font-medium"></th>
              </tr></thead>
              <tbody>
                {packs.length === 0 && <tr><td colSpan={4} className="py-6 text-center text-slate-500">Nenhum pacote criado ainda.</td></tr>}
                {packs.map((p) => (
                  <tr key={p.id} className="border-b border-white/5">
                    <td className="py-2 pr-4 text-slate-200">{p.name || "—"}</td>
                    <td className="py-2 pr-4 text-slate-300">{fmt.credits(p.credits)}</td>
                    <td className="py-2 pr-4 text-orange-300 font-semibold">{brl(p.price_cents)}</td>
                    <td className="py-2 text-right"><IconBtn icon={Trash2} title="Excluir este pacote" data-testid={`pack-del-${p.id}`} onClick={async () => { try { await api(`${apiBase}/packs/packs/${p.id}`, { method: "DELETE" }); load(); } catch (e) { toast(e.message); } }} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        </div>
      )}

      {tab === "purchases" && (
        <Card className="overflow-x-auto">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-semibold text-slate-200 flex items-center gap-2"><CreditCard className="w-4 h-4 text-orange-400" /> Compras de créditos</h2>
            {user?.role === "reseller" && <BuyCredits apiBase={apiBase} reload={load} />}
          </div>
          <table className="w-full text-sm" data-testid="purchase-list">
            <thead><tr className="text-left text-xs text-slate-500 border-b border-white/10">
              <th className="py-2 pr-4 font-medium">Quando</th><th className="py-2 pr-4 font-medium">Pacote</th>
              <th className="py-2 pr-4 font-medium">Vendedor</th><th className="py-2 pr-4 font-medium">Comprador</th>
              <th className="py-2 pr-4 font-medium">Valor</th><th className="py-2 font-medium">Status</th>
            </tr></thead>
            <tbody>
              {purchases.length === 0 && <tr><td colSpan={6} className="py-6 text-center text-slate-500">Nenhuma compra ainda.</td></tr>}
              {purchases.map((p) => (
                <tr key={p.id} className="border-b border-white/5">
                  <td className="py-2 pr-4 text-slate-400 whitespace-nowrap">{fmt.dateTime(p.created_at)}</td>
                  <td className="py-2 pr-4 text-slate-200">{p.pack_name || "—"} <span className="text-slate-500 text-xs">(+{fmt.credits(p.credits)})</span></td>
                  <td className="py-2 pr-4 text-slate-400">{p.seller}</td>
                  <td className="py-2 pr-4 text-slate-400">{p.buyer}</td>
                  <td className="py-2 pr-4 text-orange-300 font-semibold">{brl(p.amount_cents)}</td>
                  <td className="py-2">{statusChip(p.status)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}

// Resumo do faturamento (OrangeNextPainel 1.5.0): o que entrou por Pix por mês, separado por tipo
function RevenueTab({ rows }) {
  const month = (m) => {
    if (!m) return "—";
    const [y, mm] = String(m).split("-");
    return `${["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"][Number(mm) - 1]}/${y}`;
  };
  return (
    <Card className="overflow-x-auto">
      <h2 className="text-sm font-semibold text-slate-200 mb-2 flex items-center gap-2"><Landmark className="w-4 h-4 text-orange-400" /> Faturamento por mês (Pix confirmado)</h2>
      <table className="w-full text-sm" data-testid="revenue-table">
        <thead><tr className="text-left text-xs text-slate-500 border-b border-white/10">
          <th className="py-2 pr-4 font-medium">Mês</th><th className="py-2 pr-4 font-medium">Loja</th>
          <th className="py-2 pr-4 font-medium">Créditos</th><th className="py-2 pr-4 font-medium">Renovações</th>
          <th className="py-2 pr-4 font-medium">Player</th><th className="py-2 pr-4 font-medium">Total</th>
          <th className="py-2 font-medium">Cobranças</th>
        </tr></thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={7} className="py-6 text-center text-slate-500">Nenhum pagamento confirmado nos últimos 12 meses.</td></tr>}
          {rows.map((r) => (
            <tr key={r.month} className="border-b border-white/5">
              <td className="py-2 pr-4 text-slate-300">{month(r.month)}</td>
              <td className="py-2 pr-4 text-slate-400">{fmt.brl(r.store_cents || 0)}</td>
              <td className="py-2 pr-4 text-slate-400">{fmt.brl(r.credits_cents || 0)}</td>
              <td className="py-2 pr-4 text-slate-400">{fmt.brl(r.renew_cents || 0)}</td>
              <td className="py-2 pr-4 text-slate-400">{fmt.brl(r.player_cents || 0)}</td>
              <td className="py-2 pr-4 text-orange-300 font-semibold">{fmt.brl(r.total_cents || 0)}</td>
              <td className="py-2 text-slate-500">{r.count || 0}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

// Apps (APK) do dono (OrangeNextPainel 1.4.3): links de download dos players próprios,
// publicados na página pública /player para o cliente baixar
function AppsTab({ apps, form, setForm, reload }) {
  const toast = useToast();
  const add = async () => {
    try {
      await api("/admin/player/apps", { method: "POST", body: form });
      setForm({ name: "", url: "", notes: "" });
      toast("App publicado no /player");
      reload();
    } catch (e) { toast(e.message); }
  };
  return (
    <div className="grid lg:grid-cols-2 gap-4">
      <Card className="space-y-3">
        <h2 className="text-sm font-semibold text-slate-200 flex items-center gap-2"><Smartphone className="w-4 h-4 text-orange-400" /> Publicar app
          <Tip text="Links de download dos seus players (APKs). Aparecem na página pública /player, na seção “Nossos aplicativos”, para o cliente baixar." />
        </h2>
        <Field label="Nome"><Input value={form.name} onChange={(e) => setForm((o) => ({ ...o, name: e.target.value }))} placeholder="Ex.: Orange Player Android" data-testid="app-name" /></Field>
        <Field label="Link de download" tip="URL direta do APK ou da página de download.">
          <Input value={form.url} onChange={(e) => setForm((o) => ({ ...o, url: e.target.value }))} placeholder="https://…" data-testid="app-url" />
        </Field>
        <Field label="Observações (opcional)"><Input value={form.notes} onChange={(e) => setForm((o) => ({ ...o, notes: e.target.value }))} placeholder="Ex.: Android 7+, versão 2.1" data-testid="app-notes" /></Field>
        <Button icon={Smartphone} onClick={add} data-testid="app-add">Publicar</Button>
      </Card>
      <Card className="overflow-x-auto">
        <h2 className="text-sm font-semibold text-slate-200 mb-2">Apps publicados</h2>
        <table className="w-full text-sm" data-testid="app-list">
          <thead><tr className="text-left text-xs text-slate-500 border-b border-white/10">
            <th className="py-2 pr-4 font-medium">Nome</th><th className="py-2 pr-4 font-medium">Link</th>
            <th className="py-2 pr-4 font-medium">Observações</th><th className="py-2 font-medium"></th>
          </tr></thead>
          <tbody>
            {apps.length === 0 && <tr><td colSpan={4} className="py-6 text-center text-slate-500">Nenhum app publicado ainda.</td></tr>}
            {apps.map((a) => (
              <tr key={a.id} className="border-b border-white/5">
                <td className="py-2 pr-4 text-slate-200">{a.name || "—"}</td>
                <td className="py-2 pr-4 max-w-[220px] truncate text-slate-400"><a href={a.url} target="_blank" rel="noopener noreferrer" className="hover:text-orange-300">{a.url}</a></td>
                <td className="py-2 pr-4 text-slate-400">{a.notes || "—"}</td>
                <td className="py-2 text-right"><IconBtn icon={Trash2} title="Remover este app" data-testid={`app-del-${a.id}`} onClick={async () => { try { await api(`/admin/player/apps/${a.id}`, { method: "DELETE" }); reload(); } catch (e) { toast(e.message); } }} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

// Renovação automática via Pix (OrangeNextPainel 1.4.0): cobranças das linhas vencendo +
// liga/desliga e dias de antecedência (só o admin muda as configurações globais)
function RenewTab({ apiBase, rows, isAdmin, reload }) {
  const toast = useToast();
  const [on, setOn] = useState(null);
  const [days, setDays] = useState(3);
  useEffect(() => {
    api("/settings").then((x) => { setOn(x.autorenew_enabled !== false && x.autorenew_enabled !== "false"); setDays(x.autorenew_days ?? 3); }).catch(() => {});
  }, []);
  const saveCfg = async (v) => {
    setOn(v);
    try { await api("/settings", { method: "POST", body: { autorenew_enabled: v } }); toast(v ? "Renovação automática ligada" : "Renovação automática desligada"); } catch (e) { toast(e.message, "err"); }
  };
  const saveDays = async () => {
    try { await api("/settings", { method: "POST", body: { autorenew_days: Number(days) } }); toast("Antecedência salva"); } catch (e) { toast(e.message, "err"); }
  };
  const confirm = async (id) => {
    try { await api(`${apiBase}/renew/${id}/confirm`, { method: "POST", body: {} }); toast("Cobrança confirmada — linha renovada"); reload(); } catch (e) { toast(e.message, "err"); }
  };
  return (
    <Card className="overflow-x-auto" data-testid="renew-tab">
      <div className="flex items-center justify-between gap-4 mb-3 flex-wrap">
        <h2 className="text-sm font-semibold text-slate-200 flex items-center gap-2"><RefreshCw className="w-4 h-4 text-orange-400" /> Renovação automática via Pix</h2>
        {isAdmin && on !== null && (
          <div className="flex items-center gap-3">
            <Toggle checked={!!on} onChange={saveCfg} label="Ativa" testid="autorenew-toggle" />
            <div className="flex items-center gap-1">
              <Input type="number" min={1} max={30} value={days} onChange={(e) => setDays(e.target.value)} className="w-16 h-8 text-xs" data-testid="autorenew-days" />
              <span className="text-xs text-slate-500">dias antes</span>
              <Button variant="ghost" onClick={saveDays} className="h-8 text-xs px-2">Salvar</Button>
            </div>
          </div>
        )}
      </div>
      <p className="text-xs text-slate-500 mb-3 leading-relaxed">
        Linhas que vencem em breve recebem uma cobrança Pix pelo preço do próprio pacote
        (aba Preços (Pix) da Loja) e o link público <b>/renovar/&lt;token&gt;</b> vai para o seu Telegram —
        passe ao cliente: ele paga o QR e a linha estende sozinha, sem gastar seus créditos.
      </p>
      <table className="w-full text-sm" data-testid="renew-list">
        <thead><tr className="text-left text-xs text-slate-500 border-b border-white/10">
          <th className="py-2 pr-4 font-medium">Quando</th><th className="py-2 pr-4 font-medium">Linha</th>
          <th className="py-2 pr-4 font-medium">Valor</th><th className="py-2 pr-4 font-medium">Status</th>
          <th className="py-2 pr-4 font-medium">Link do cliente</th><th className="py-2 font-medium"></th>
        </tr></thead>
        <tbody>
          {rows.length === 0 && <tr><td colSpan={6} className="py-6 text-center text-slate-500">Nenhuma cobrança de renovação ainda — aparece quando uma linha com preço definido chega aos {days} dias do vencimento.</td></tr>}
          {rows.map((r) => (
            <tr key={r.id} className="border-b border-white/5">
              <td className="py-2 pr-4 text-slate-400 whitespace-nowrap">{fmt.dateTime(r.created_at)}</td>
              <td className="py-2 pr-4 text-slate-200">{r.username || "—"}</td>
              <td className="py-2 pr-4 text-orange-300 font-semibold">{brl(r.amount_cents)}</td>
              <td className="py-2 pr-4">{statusChip(r.status)}</td>
              <td className="py-2 pr-4">{r.token ? <CopyBtn text={`${window.location.origin}/renovar/${r.token}`} what="Link de renovação" /> : "—"}</td>
              <td className="py-2">{r.status === "pending" && <Button variant="ghost" className="h-7 text-xs px-2" onClick={() => confirm(r.id)} data-testid={`renew-confirm-${r.id}`}>Confirmar</Button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

// compra de pacote pelo revendedor (o sub compra do superior)
function BuyCredits({ apiBase, reload }) {
  const [open, setOpen] = useState(false);
  const [packs, setPacks] = useState([]);
  const [qr, setQr] = useState(null);
  const toast = useToast();
  useEffect(() => { if (open) api(`${apiBase}/packs/packs`).then(setPacks).catch((e) => toast(e.message)); }, [open, apiBase]);
  const buy = async (id) => {
    try {
      const j = await api(`${apiBase}/packs/buy`, { method: "POST", body: { pack_id: id } });
      setQr(j);
      const t = setInterval(async () => {
        try {
          const st = await api(`${apiBase}/packs/purchases`);
          const mine = (st || []).find((x) => x.id === j.purchase_id && x.status === "paid");
          if (mine) { clearInterval(t); setQr(null); setOpen(false); reload(); toast("Créditos adicionados ao seu saldo!"); }
        } catch (e) {}
      }, 3000);
    } catch (e) { toast(e.message); }
  };
  return (
    <>
      <Button icon={Wallet} onClick={() => setOpen(true)} data-testid="buy-credits">Comprar créditos</Button>
      {open && (
        <div className="fixed inset-0 bg-black/70 z-50 grid place-items-center p-4" onClick={() => setOpen(false)}>
          <Card className="max-w-md w-full space-y-3" onClick={(e) => e.stopPropagation()}>
            {!qr && <div className="space-y-2">
              <h3 className="text-sm font-semibold">Escolha o pacote</h3>
              {packs.filter((p) => p.active).map((p) => (
                <Button key={p.id} icon={Wallet} className="w-full" onClick={() => buy(p.id)} data-testid={`buy-pack-${p.id}`}>
                  {p.name || "Pacote"} · {fmt.credits(p.credits)} créditos · {fmt.brl(p.price_cents)}
                </Button>
              ))}
              {packs.filter((p) => p.active).length === 0 && <p className="text-xs text-slate-500">Nenhum pacote disponível: quem revende para você ainda não criou pacotes.</p>}
            </div>}
            {qr && <div className="space-y-2 text-center">
              <h3 className="text-sm font-semibold">Pague com Pix para receber os créditos</h3>
              <PixQr charge={qr} />
              <p className="text-xs text-amber-300">Aguardando pagamento… os créditos caem automaticamente.</p>
            </div>}
            <Button className="w-full ghost" onClick={() => setOpen(false)}>Fechar</Button>
          </Card>
        </div>
      )}
    </>
  );
}

export function PixQr({ charge }) {
  if (charge.qr_base64) return <img src={`data:image/png;base64,${charge.qr_base64}`} alt="QR Pix" className="mx-auto max-w-[240px] bg-white rounded-lg p-2" />;
  if (charge.qr_payload && window.qrcode) {
    try { const q = window.qrcode(0, "M"); q.addData(charge.qr_payload); q.make(); return <div className="text-center" dangerouslySetInnerHTML={{ __html: q.createImgTag(4, 8) }} />; } catch (e) {}
  }
  return <textarea readOnly rows={3} value={charge.copy_paste || ""} onClick={(e) => e.target.select()} className="w-full text-[11px] font-mono" />;
}
