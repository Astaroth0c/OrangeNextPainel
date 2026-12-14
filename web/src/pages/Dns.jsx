import { useEffect, useState } from "react";
import { CheckCircle2, Globe, Plus, RefreshCw, Trash2, XCircle } from "lucide-react";
import { api, fmt } from "../api";
import { Button, Card, Field, IconBtn, Input, PageHead, Tip, Toggle, useToast } from "../ui";

// Domínios & DNS (OrangeNextPainel): mapa de hostnames → IP esperado, com verificação
// de resolução, e DNS dinâmico (Cloudflare) que mantém o registro A do painel no ar
// mesmo quando o IP do servidor muda.

const OkChip = ({ ok, last }) => ok === true
  ? <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium text-emerald-300 border-emerald-500/30 bg-emerald-500/10"><CheckCircle2 className="w-3 h-3" />Apontando certo</span>
  : ok === false
    ? <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium text-rose-300 border-rose-500/30 bg-rose-500/10"><XCircle className="w-3 h-3" />Diferente (resolvido: {last || "?"})</span>
    : <span className="text-[10px] text-slate-500">Não verificado</span>;

export default function Dns() {
  const [rows, setRows] = useState([]);
  const [host, setHost] = useState("");
  const [ip, setIp] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(null);
  const [ddns, setDdns] = useState(null);
  const [ddnsSaving, setDdnsSaving] = useState(false);
  const toast = useToast();

  const load = () => {
    api("/admin/dns").then(setRows).catch((e) => toast(e.message));
    api("/admin/settings").then((s) => setDdns({
      ddns_enabled: s.ddns_enabled === true,
      ddns_token: s.ddns_token || "",
      ddns_zone: s.ddns_zone || "",
      ddns_record: s.ddns_record || "",
    })).catch(() => {});
  };
  useEffect(load, []);

  const add = async () => {
    if (!host.trim()) return toast("Informe o hostname");
    setBusy(true);
    try {
      await api("/admin/dns", { method: "POST", body: { host: host.trim(), target_ip: ip.trim(), note: note.trim() } });
      setHost(""); setIp(""); setNote("");
      toast("Hostname salvo — verifique se o DNS já aponta");
      load();
    } catch (e) { toast(e.message); }
    setBusy(false);
  };
  const del = async (id) => {
    try { await api(`/admin/dns/${id}`, { method: "DELETE" }); load(); } catch (e) { toast(e.message); }
  };
  const check = async (id) => {
    setChecking(id);
    try { await api(`/admin/dns/${id}/check`, { method: "POST" }); load(); } catch (e) { toast(e.message); }
    setChecking(null);
  };
  const setD = (k, v) => setDdns((o) => ({ ...o, [k]: v }));
  const saveDdns = async () => {
    setDdnsSaving(true);
    try {
      await api("/admin/settings", { method: "PUT", body: ddns });
      toast("DNS dinâmico salvo — o painel checa a cada 5 minutos");
    } catch (e) { toast(e.message); }
    setDdnsSaving(false);
  };
  const checkDdns = async () => {
    setDdnsSaving(true);
    try { await api("/admin/ddns/ddns/check", { method: "POST" }); toast("Registro atualizado com o IP público atual"); }
    catch (e) { toast(e.message); }
    setDdnsSaving(false);
  };

  return (
    <div className="space-y-4" data-testid="dns-page">
      <PageHead
        title="Domínios & DNS"
        sub="Mapa de quem aponta para onde: registre os hostnames dos clientes (ou seus) com o IP esperado, verifique a resolução e mantenha o DNS do painel sempre correto com o DNS dinâmico."
      >
        <Button onClick={load} testid="dns-reload"><RefreshCw className="w-4 h-4" /> Recarregar</Button>
      </PageHead>

      <div className="grid lg:grid-cols-2 gap-4">
        <Card className="p-4 space-y-4">
          <h2 className="text-sm font-semibold text-slate-200 flex items-center gap-2"><Globe className="w-4 h-4 text-orange-400" /> Hostnames</h2>
          <div className="grid sm:grid-cols-3 gap-3">
            <Field label="Hostname" tip="O nome que o cliente usa no app (ex.: tv.cliente.com). Sem http:// e sem porta.">
              <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="tv.cliente.com" data-testid="dns-host" />
            </Field>
            <Field label="IP esperado" tip="O endereço para onde este nome deve apontar (o IP do seu servidor ou de um proxy).">
              <Input value={ip} onChange={(e) => setIp(e.target.value)} placeholder="192.0.2.10" data-testid="dns-target" />
            </Field>
            <Field label="Observação" tip="Para você lembrar de quem é esse hostname (opcional).">
              <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Cliente TV Plus" data-testid="dns-note" />
            </Field>
          </div>
          <Button variant="primary" onClick={add} loading={busy} testid="dns-add"><Plus className="w-4 h-4" /> Adicionar</Button>

          <div className="divide-y divide-white/5 border border-white/5 rounded-lg">
            {rows.length === 0 && <div className="px-3 py-6 text-sm text-slate-500" data-testid="dns-empty">Nenhum hostname ainda. Adicione o primeiro acima.</div>}
            {rows.map((r, i) => (
              <div key={r.id} className="flex flex-wrap items-center gap-2 px-3 py-2" data-testid={`dns-row-${i}`}>
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-sm text-slate-100 truncate">{r.host}</div>
                  <div className="text-[11px] text-slate-500">→ {r.target_ip || "?"}{r.note ? ` · ${r.note}` : ""}{r.checked_at ? ` · verificado ${fmt.dateTime(r.checked_at)}` : ""}</div>
                </div>
                <OkChip ok={r.ok} last={r.last_ip} />
                <Button className="h-7 px-2 text-[11px]" onClick={() => check(r.id)} loading={checking === r.id} testid={`dns-check-${i}`}>Verificar</Button>
                <IconBtn icon={Trash2} title="Remover hostname" onClick={() => del(r.id)} testid={`dns-del-${i}`} />
              </div>
            ))}
          </div>
        </Card>

        <Card className="p-4 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-200 flex items-center gap-2"><Globe className="w-4 h-4 text-orange-400" /> DNS dinâmico (Cloudflare)</h2>
            <Tip text="Quando o IP do seu servidor muda (redes residenciais), o painel descobre o novo IP e atualiza o registro A no Cloudflare automaticamente, a cada 5 minutos." />
          </div>
          {!ddns ? <div className="text-sm text-slate-500" data-testid="ddns-loading">Carregando…</div> : (
            <>
              <span className="flex items-center gap-2 text-xs text-slate-400">
                Ligado
                <Toggle checked={ddns.ddns_enabled} onChange={(v) => setD("ddns_enabled", v)} testid="ddns-enabled" />
              </span>
              <Field label="Token da API" tip="Token do Cloudflare com permissão de editar DNS na zona (Zone > DNS > Edit). Crie um token em dash.cloudflare.com > Meu perfil > Tokens de API.">
                <Input value={ddns.ddns_token} onChange={(e) => setD("ddns_token", e.target.value)} placeholder="token do Cloudflare" data-testid="ddns-token" />
              </Field>
              <div className="grid sm:grid-cols-2 gap-3">
                <Field label="Zona (ID)" tip="O ID da zona no Cloudflare: abra o domínio em DNS > visão geral — o ID fica na barra lateral direita.">
                  <Input value={ddns.ddns_zone} onChange={(e) => setD("ddns_zone", e.target.value)} placeholder="id da zona" data-testid="ddns-zone" />
                </Field>
                <Field label="Registro (nome)" tip="O nome do registro A a manter atualizado, ex.: tv.seudominio.com. O registro precisa existir (crie uma vez no Cloudflare).">
                  <Input value={ddns.ddns_record} onChange={(e) => setD("ddns_record", e.target.value)} placeholder="tv.seudominio.com" data-testid="ddns-record" />
                </Field>
              </div>
              <div className="flex gap-2">
                <Button variant="primary" onClick={saveDdns} loading={ddnsSaving} testid="ddns-save">Salvar</Button>
                <Button onClick={checkDdns} loading={ddnsSaving} testid="ddns-check">Verificar agora</Button>
              </div>
              <p className="text-[11px] text-slate-500">O painel descobre o próprio IP público (ipify) e só atualiza o registro quando ele muda.</p>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}
