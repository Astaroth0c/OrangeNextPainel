import { useEffect, useState } from "react";
import { KeyRound, RefreshCw, Save, ShieldCheck } from "lucide-react";
import { api } from "../api";
import { useAuth } from "../App";
import { Button, Card, Confirm, CopyBtn, Field, PageHead, Textarea, cx, useToast } from "../ui";
import { PasswordCard } from "./Settings";
import { AccountTabs } from "./RenewalCard";

// My account (reseller): the API key of the Trial / Line API (seen, copied, replaced), the IPs allowed to use it, the password
export default function ResellerAccount() {
  const { user } = useAuth();
  return (
    <div className="space-y-4 rise" data-testid="reseller-account-page">
      <PageHead title="Minha conta" sub={`Signed in as ${user.username}${user.group_name ? ` · ${user.group_name}` : ""}`} />
      <AccountTabs base="/reseller/renewal_card">
        <ApiKeyCard />
        <PasswordCard />
      </AccountTabs>
    </div>
  );
}

const state = (k) => (!k.api_on ? ["off", "Reseller API turned off by the administrator"] : !k.api_enabled ? ["off", "Turned off for your account by the administrator"] : ["on", "Ativo"]);

function ApiKeyCard() {
  const toast = useToast();
  const { info } = useAuth();
  const [k, setK] = useState(null);
  const [ips, setIps] = useState("");
  const [shown, setShown] = useState(false);
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const put = (r) => { setK(r); setIps((r.api_ips || "").split(",").filter(Boolean).join("\n")); };
  useEffect(() => { api("/reseller/api_key").then(put).catch((e) => toast(e.message, "err")); }, [toast]);
  if (!k) return null;
  const [st, label] = state(k);
  const base = String(k.api_base || info.public_url || window.location.origin).replace(/\/+$/, "");
  const renew = async () => {
    setBusy(true);
    try { put(await api("/reseller/api_key/new", { method: "POST", body: {} })); setShown(true); toast("New API key ready: the old one no longer works"); } catch (e) { toast(e.message, "err"); }
    setBusy(false); setAsk(false);
  };
  const saveIps = async () => {
    setBusy(true);
    try { put(await api("/reseller/api_key", { method: "PUT", body: { api_ips: ips.split(/[\s,;]+/).filter(Boolean).join(",") } })); toast("Allowed IPs saved"); } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  const ipsChanged = ips.split(/[\s,;]+/).filter(Boolean).sort().join(",") !== (k.api_ips || "").split(",").filter(Boolean).sort().join(",");
  return (
    <Card className="p-5 space-y-4" data-testid="reseller-api-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-mono text-sm font-semibold flex items-center gap-2"><KeyRound className="w-4 h-4 text-orange-300" />Minha chave de API</h2>
          <p className="text-xs text-slate-400 mt-1">Para seu site, loja ou bot: a API de Teste e a API de Linha (compatível com XC VM) criam e renovam suas linhas com <span className="font-mono">api_key=</span>your key.</p>
        </div>
        <span className={cx("inline-flex items-center gap-1.5 px-2 py-1 rounded border text-[11px] font-medium", st === "on" ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300" : "border-rose-500/30 bg-rose-500/10 text-rose-300")}
          data-testid="reseller-api-state">{label}</span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-sm text-slate-200 flex-1 min-w-[260px] break-all tracking-wide rounded-md border border-white/10 bg-black/20 px-3 py-2" data-testid="reseller-api-key">
          {shown ? k.api_key : `${"•".repeat(16)}${k.api_key.slice(-4)}`}
        </span>
        <Button onClick={() => setShown(!shown)} data-testid="reseller-api-show-btn">{shown ? "Hide" : "Show"}</Button>
        <CopyBtn text={k.api_key} what="API key" testid="reseller-api-copy-btn" />
        <Button icon={RefreshCw} onClick={() => setAsk(true)} data-testid="reseller-api-new-btn">Nova chave</Button>
      </div>
      <div className="rounded-md border border-slate-800 bg-black/20 p-3 space-y-1.5" data-testid="reseller-api-address">
        <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">Endereço de API</div>
        {[["Trial API", "/trial_api"], ["Line API", "/line_api"]].map(([l, p]) => (
          <div key={p} className="flex flex-wrap items-center gap-2 text-xs">
            <span className="w-20 text-slate-500">{l}</span><span className="font-mono text-orange-300 break-all">{base}{p}</span><CopyBtn text={`${base}${p}`} what={l} testid={`reseller-api-copy${p.replace("/", "-")}`} />
          </div>
        ))}
      </div>
      <Field label="IPs permitidos (opcional)" hint="Vazio = sua chave funciona de qualquer IP. Para limitar, um IP ou intervalo (CIDR) por linha, ex.: 203.0.113.10 ou 198.51.100.0/24.">
        <Textarea rows={3} value={ips} onChange={(e) => setIps(e.target.value)} placeholder="Qualquer IP" data-testid="reseller-api-ips" />
      </Field>
      <div className="flex items-center justify-between gap-3">
        <span className="text-[11px] text-slate-500 flex items-center gap-1.5"><ShieldCheck className="w-3.5 h-3.5" />Mantenha sua chave em segredo: quem a tiver pode criar linhas com seus créditos.</span>
        <Button variant="primary" icon={Save} loading={busy} disabled={!ipsChanged} onClick={saveIps} data-testid="reseller-api-ips-save-btn">Salvar IPs</Button>
      </div>
      <Confirm open={ask} danger busy={busy} title="Criar uma nova chave de API?" onCancel={() => setAsk(false)} onConfirm={renew}
        message="Sua chave atual para de funcionar imediatamente: coloque a nova no seu site, loja ou bot." />
    </Card>
  );
}
