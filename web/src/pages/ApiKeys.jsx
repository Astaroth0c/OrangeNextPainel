import { useEffect, useState } from "react";
import { Eye, EyeOff, RefreshCw, Save, KeyRound, AlertTriangle } from "lucide-react";
import { api } from "../api";
import { useAuth } from "../App";
import ResourcePage from "../Resource";
import { Button, Card, Confirm, CopyBtn, Field, Go, Input, PageHead, Select, Textarea, Toggle, cx, useToast } from "../ui";
import { CodeInput, CodeSwitch, genCode } from "./codes";

// letters and digits without the look-alikes (l, o, I, O, 0, 1), as the panel's own keys
const CHARS = [..."abcdefghijkmnpqrstuvwxyz"].flatMap((c) => [c, c.toUpperCase()]).filter((c) => c !== "I").concat([..."23456789"]);
// 40 random characters, each equally likely (bytes above the last full round of the alphabet are dropped)
export const newKey = () => {
  let k = "";
  while (k.length < 40) for (const b of crypto.getRandomValues(new Uint8Array(40))) if (b < 256 - (256 % CHARS.length) && k.length < 40) k += CHARS[b % CHARS.length];
  return k;
};

// hidden key: Show (then editable), Copy, Regenerate (asked first); never emptied (the API is turned off instead)
export function SecretKey({ value, onChange, testid }) {
  const [shown, setShown] = useState(false);
  const [ask, setAsk] = useState(false);
  const regen = () => { onChange(newKey()); setShown(true); setAsk(false); };
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid={testid}>
      {shown
        ? <Input value={value} onChange={(e) => onChange(e.target.value.trim())} className="flex-1 min-w-[280px]" data-testid={`${testid}-input`} />
        : <span className="font-mono text-sm text-slate-300 flex-1 min-w-[280px] tracking-wider" data-testid={`${testid}-masked`}>{value ? `${"•".repeat(16)}${value.slice(-4)}` : <span className="text-slate-500 tracking-normal">Nenhuma chave ainda</span>}</span>}
      <Button icon={shown ? EyeOff : Eye} onClick={() => setShown(!shown)} disabled={!value} data-testid={`${testid}-show-btn`}>{shown ? "Hide" : "Show"}</Button>
      {value && <CopyBtn text={value} what="API key" testid={`${testid}-copy-btn`} />}
      <Button icon={RefreshCw} onClick={() => (value ? setAsk(true) : regen())} data-testid={`${testid}-regen-btn`}>{value ? "Regenerate" : "Generate"}</Button>
      <Confirm open={ask} danger title="Regerar esta chave?" onCancel={() => setAsk(false)} onConfirm={regen}
        message="Uma chave nova aleatória substitui esta. Depois de salvar, a chave atual para de funcionar: entregue a nova ao site ou aos scripts que a usam." />
    </div>
  );
}

function IpList({ value, onChange, testid, hint }) {
  const [txt, setTxt] = useState((value || []).join("\n"));
  return (
    <Field label="Chamadores permitidos (endereços IP)" hint={hint}>
      <Textarea rows={4} value={txt} placeholder="Um IP por linha, ex.: 203.0.113.10" data-testid={testid}
        onChange={(e) => { setTxt(e.target.value); onChange(e.target.value.split(/[\s,]+/).filter(Boolean)); }} />
    </Field>
  );
}

const On = ({ checked, onChange, testid }) => <Toggle checked={checked} onChange={onChange} testid={testid} label={checked ? "API on" : "API off (key kept)"} />;

const H = ({ title, children }) => (
  <div>
    <h2 className="font-mono text-sm font-semibold">{title}</h2>
    <p className="text-xs text-slate-400 mt-1">{children}</p>
  </div>
);

// Trial / Line API (administrators' keys, callers) and XAccel API, saved together
// an API's address on this panel, to give to the scripts (Copy)
function Addrs({ rows, testid }) {
  const { info } = useAuth();
  const base = String(info.public_url || window.location.origin).replace(/\/+$/, "");
  return (
    <div className="rounded-md border border-slate-800 bg-black/20 p-3 space-y-1.5" data-testid={testid}>
      <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">Endereço de API</div>
      {rows.map(([label, path, k]) => (
        <div key={k} className="flex flex-wrap items-center gap-2 text-xs">
          <span className="w-40 shrink-0 text-slate-400">{label}</span>
          <span className="font-mono text-orange-300 break-all" data-testid={`${testid}-${k}`}>{base}{path}</span>
          <CopyBtn text={`${base}${path}`} what="Address" testid={`${testid}-${k}-copy`} />
        </div>
      ))}
    </div>
  );
}

function ApiKeys({ d, setD, reload }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const xa = (k, v) => setD({ ...d, xaapi: { ...d.xaapi, [k]: v } });
  const o1 = (k, v) => setD({ ...d, o11: { ...d.o11, [k]: v } });
  const adm = (id, k, v) => setD({ ...d, admins: d.admins.map((a) => (a.id === id ? { ...a, [k]: v } : a)) });
  const save = async () => {
    setBusy(true);
    try {
      await api("/admin/api_keys", { method: "PUT", body: { xc: d.xc, xaapi: d.xaapi, o11: d.o11, admins: d.admins.map(({ id, api_key, api_enabled }) => ({ id, api_key, api_enabled })) } });
      reload();
      toast("API keys saved");
    } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  return (
    <>
      <Card className="p-5 space-y-4" data-testid="api-keys-xc">
        <H title="API de Teste & API de Linha (compatível com XC VM)">/trial_api and /line_api with <span className="font-mono">api_key=</span>. An administrator's key works on the admin lines; each reseller's key (below) on its own lines.</H>
        <Addrs testid="api-xc-address" rows={[["Trial API", "/trial_api", "trial"], ["Line API", "/line_api", "line"]]} />
        {d.admins.map((a) => (
          <div key={a.id} className="rounded-md border border-slate-800 p-3 space-y-2" data-testid={`api-admin-${a.id}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-sm text-orange-300">{a.username}{!a.enabled && <span className="text-slate-500"> (account disabled)</span>}</span>
              <On checked={a.api_enabled} onChange={(x) => adm(a.id, "api_enabled", x)} testid={`api-admin-${a.id}-toggle`} />
            </div>
            <SecretKey value={a.api_key} onChange={(x) => adm(a.id, "api_key", x)} testid={`api-admin-${a.id}-key`} />
          </div>
        ))}
        <IpList value={d.xc.ips} onChange={(x) => setD({ ...d, xc: { ...d.xc, ips: x } })} testid="api-xc-ips" hint="Para as chaves dos administradores: os servidores do cluster e o próprio painel são sempre permitidos; outros chamadores recebem IP_NOT_ALLOWED. A chave de um revendedor funciona de qualquer IP, ou só dos IPs definidos para ela (Minha conta dele, ou abaixo)." />
      </Card>
      <Card className="p-5 space-y-4" data-testid="api-keys-xaapi">
        <H title="XAccel stream API">XAccel Engine API v1 (<span className="font-mono">/api/v1/streams/…</span>) and its former routes (<span className="font-mono">/xaapi/stream/…</span>) with <span className="font-mono">Authorization: Token …</span>: scripts read the channels, change their sources (dynamic URL, ClearKey, proxy, headers), start, stop and restart them.</H>
        <Addrs testid="api-xaapi-address" rows={[["XAccel (former routes)", "/xaapi", "old"], ["XAccel Engine API v1", "/api/v1", "v1"]]} />
        <Field label="Token" as="div"><SecretKey value={d.xaapi.token} onChange={(x) => xa("token", x)} testid="api-xaapi-token" /></Field>
        <IpList value={d.xaapi.ips} onChange={(x) => xa("ips", x)} testid="api-xaapi-ips" hint="Só estes IPs podem chamá-la (vazio = ninguém)." />
        <div className="flex flex-wrap items-end gap-6">
          <Toggle checked={d.xaapi.write_enabled} onChange={(x) => xa("write_enabled", x)} testid="api-xaapi-write-toggle" label={d.xaapi.write_enabled ? "Changes applied" : "Dry run (changes answered, not applied)"} />
          <Field label="Esperar após uma alteração (ms)" className="w-52">
            <Input type="number" min={0} max={60000} value={d.xaapi.apply_wait_ms} onChange={(e) => xa("apply_wait_ms", Number(e.target.value))} data-testid="api-xaapi-wait" />
          </Field>
        </div>
      </Card>
      <Card className="p-5 space-y-4" data-testid="api-keys-o11">
        <H title="O11 API">O11 v4 / O11 Pro routes: <span className="font-mono">POST /api/login</span> with this login gives a token, then <span className="font-mono">Authorization: &lt;token&gt;</span> on <span className="font-mono">/api/stream/…</span> and <span className="font-mono">/api/provider/…</span>. O11 scripts add, edit, delete, start and stop channels: a provider is a live category, a stream is one of its channels.</H>
        <Addrs testid="api-o11-address" rows={[["O11 server address", "", "base"], ["Login", "/api/login", "login"]]} />
        <div className="grid gap-4 md:grid-cols-[16rem_1fr]">
          <Field label="Login"><Input value={d.o11.user} onChange={(e) => o1("user", e.target.value.trim())} data-testid="api-o11-user" /></Field>
          <Field label="Senha" as="div"><SecretKey value={d.o11.password} onChange={(x) => o1("password", x)} testid="api-o11-password" /></Field>
        </div>
        <IpList value={d.o11.ips} onChange={(x) => o1("ips", x)} testid="api-o11-ips" hint="Só estes IPs podem chamá-la (vazio = ninguém). Uma nova senha encerra os tokens já emitidos." />
      </Card>
      <div className="flex justify-end">
        <Button variant="primary" icon={Save} loading={busy} onClick={save} data-testid="api-keys-save-btn">Salvar chaves de API</Button>
      </div>
    </>
  );
}

// each API on / off at once (asked before turning one off); keys and addresses are kept
const SWITCHES = [
  ["admin", "Admin API", "Trial / Line API with the administrators' keys", "Every administrator key is refused"],
  ["reseller", "Reseller API", "Trial / Line API with the resellers' keys", "Every reseller key is refused"],
  ["xaapi", "XAccel API", "Channel scripts with the XAccel token", "The XAccel token is refused"],
  ["o11", "O11 API", "O11 v4 / O11 Pro scripts with the O11 login", "The O11 login and its tokens are refused"],
];
const OWN = ["xaapi", "o11"];
function ApiSwitches({ d, reload }) {
  const toast = useToast();
  const [ask, setAsk] = useState(null);
  const [busy, setBusy] = useState(false);
  const on = (k) => (OWN.includes(k) ? d[k].enabled : d.xc[`${k}_enabled`]);
  const flip = async (k) => {
    setBusy(true);
    const v = !on(k);
    try {
      await api("/admin/api_keys", { method: "PUT", body: OWN.includes(k) ? { [k]: { enabled: v } } : { xc: { [`${k}_enabled`]: v } } });
      toast(`${SWITCHES.find((s) => s[0] === k)[1]} turned ${v ? "on" : "off"}`); reload();
    } catch (e) { toast(e.message, "err"); }
    setBusy(false); setAsk(null);
  };
  const cur = SWITCHES.find((s) => s[0] === ask);
  return (
    <Card className="p-5 space-y-4" data-testid="api-switches">
      <H title="APIs ligadas / desligadas">Desligada recusa na hora toda chamada daquela API. As chaves, o token e os endereços ficam guardados para quando você ligá-la de novo.</H>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {SWITCHES.map(([k, label, sub]) => (
          <div key={k} className="rounded-md border border-slate-800 p-3 flex items-start justify-between gap-3" data-testid={`api-switch-${k}`}>
            <div><div className="text-sm font-medium">{label}</div><div className="text-[11px] text-slate-500 mt-0.5">{sub}</div></div>
            <Toggle checked={on(k)} onChange={() => (on(k) ? setAsk(k) : flip(k))} label={on(k) ? "On" : "Off"} testid={`api-switch-${k}-toggle`} />
          </div>
        ))}
      </div>
      <Confirm open={!!cur} danger busy={busy} title={cur ? `Turn the ${cur[1]} off?` : ""} onCancel={() => setAsk(null)} onConfirm={() => flip(ask)}
        message={cur ? `${cur[3]} until you turn it on again. Nothing is deleted.` : ""} />
    </Card>
  );
}

// one reseller's key, saved on its own (here and in the reseller's form)
function ResellerKey({ id, init, children }) {
  const toast = useToast();
  const [k, setK] = useState(init);
  const [orig, setOrig] = useState(init);
  const [busy, setBusy] = useState(false);
  const changed = k.api_key !== orig.api_key || k.api_enabled !== orig.api_enabled || (k.api_ips || "") !== (orig.api_ips || "");
  const save = async () => {
    setBusy(true);
    try { const r = await api(`/admin/resellers/${id}/api_key`, { method: "PUT", body: { api_key: k.api_key, api_enabled: k.api_enabled, api_ips: k.api_ips || "" } }); setK(r); setOrig(r); toast("API key saved"); } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  return (
    <div className="space-y-2" data-testid={`reseller-api-key-${id}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-3">{children}<On checked={k.api_enabled} onChange={(x) => setK({ ...k, api_enabled: x })} testid={`reseller-api-toggle-${id}`} /></span>
        {changed && <Button variant="primary" icon={Save} loading={busy} onClick={save} data-testid={`reseller-api-save-btn-${id}`}>Salvar chave</Button>}
      </div>
      <SecretKey value={k.api_key} onChange={(x) => setK({ ...k, api_key: x })} testid={`reseller-api-key-field-${id}`} />
      <Input value={k.api_ips || ""} onChange={(e) => setK({ ...k, api_ips: e.target.value })} placeholder="IPs permitidos: qualquer (o revendedor pode limitar em Minha conta)"
        className="text-xs" data-testid={`reseller-api-ips-${id}`} />
    </div>
  );
}

// the one address every reseller sees in My account for the Trial / Line API (the others keep answering)
function ResellerBase({ d, reload }) {
  const toast = useToast();
  const opts = d.reseller_bases || [];
  const [v, setV] = useState(d.xc.reseller_base || "");
  const [busy, setBusy] = useState(false);
  const cf = opts.find((o) => o.base === v)?.cloudflare;
  const save = async () => {
    setBusy(true);
    try { await api("/admin/api_keys", { method: "PUT", body: { xc: { reseller_base: v } } }); toast("Address shown to resellers saved"); reload(); } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  return (
    <div className="rounded-md border border-slate-800 bg-black/20 p-3 space-y-2" data-testid="api-reseller-base">
      <div className="text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500">Endereço mostrado aos revendedores</div>
      <div className="flex flex-wrap items-center gap-2">
        <Select className="flex-1 min-w-[260px]" value={v} onChange={(e) => setV(e.target.value)} data-testid="api-reseller-base-select"
          placeholder="Automático: o endereço em que o revendedor entra"
          options={opts.map((o) => ({ value: o.base, label: `${o.base}${o.cloudflare ? " · Cloudflare" : ""}` }))} />
        <Button variant="primary" icon={Save} loading={busy} disabled={v === (d.xc.reseller_base || "")} onClick={save} data-testid="api-reseller-base-save-btn">Salvar</Button>
      </div>
      <p className="text-[11px] text-slate-400">Cada revendedor vê este endereço para a API de Teste / Linha em Minha conta. Os outros endereços do painel continuam respondendo à API. As opções são os domínios do servidor principal (Servidores &gt; Editar &gt; Domínios).</p>
      <p className={cx("text-[11px] flex items-start gap-1.5", cf ? "text-rose-300" : "text-amber-300/90")} data-testid="api-reseller-base-cloudflare">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-px" />
        {cf ? "This domain goes through Cloudflare: the API calls of the resellers' websites, shops and bots may be blocked or challenged. Prefer a domain that points straight to the server." : "A domain behind Cloudflare (orange cloud) may not work for the API: Cloudflare can block or challenge the calls of websites, shops and bots. Prefer a domain that points straight to the server (grey cloud)."}
      </p>
    </div>
  );
}

function ResellerKeys({ rows, d, reload }) {
  return (
    <Card className="p-5 space-y-4" data-testid="api-keys-resellers">
      <H title="Chaves de API de revendedores">A chave de cada revendedor para a API de Teste / Linha, criada junto com o revendedor e mostrada em Minha conta (onde ele pode criar outra). Funciona de qualquer IP, a menos que IPs permitidos sejam definidos. Desligue a API de um revendedor para recusar a chave dele.</H>
      <ResellerBase d={d} reload={reload} />
      {rows.length === 0 && <p className="text-xs text-slate-500" data-testid="api-resellers-empty">Nenhum revendedor ainda.</p>}
      {rows.map((r) => (
        <div key={r.id} className="rounded-md border border-slate-800 p-3">
          <ResellerKey id={r.id} init={r}>
            <Go to={`/resellers?open=${r.id}`} testid={`api-reseller-${r.id}`} className="font-mono text-sm text-orange-300">{r.username}</Go>
            {!r.enabled && <span className="text-xs text-slate-500">(account disabled)</span>}
          </ResellerKey>
        </div>
      ))}
    </Card>
  );
}

// API addresses: like XC VM's Admin API / Reseller API access codes
function ApiCodes() {
  const { info } = useAuth();
  const [rk, setRk] = useState(0);
  const url = (c) => `${info.public_url}/${c}/trial_api`;
  return (
    <ResourcePage testid="api-codes" title="Endereços de API" sub="Like XC VM's Admin API / Reseller API codes: /CODE/trial_api and /CODE/line_api answer for the keys of their kind. They never open the panel. Turned off, never deleted."
      endpoint="/admin/api_codes" reloadKey={rk} canDelete={false} bulk={[]} createLabel="Add API address" compact
      defaults={{ code: genCode(), kind: "admin", whitelist: "", enabled: true, notes: "" }}
      fields={[
        { key: "code", label: "Code", type: "custom", render: (v, set) => <CodeInput v={v} set={set} /> },
        { key: "kind", label: "Keys accepted", type: "select", stringValue: true, noEmpty: true, options: [{ value: "admin", label: "Administrator keys (Admin API)" }, { value: "reseller", label: "Chaves de revendedor (API de Revendedor)" }] },
        { key: "whitelist", label: "IPs permitidos", type: "custom", render: (v, set) => v.kind === "reseller"
          ? <p className="text-xs text-slate-400" data-testid="api-code-reseller-ips-note">Todos os revendedores usam este endereço: os IPs permitidos ficam na chave de cada revendedor (Minha conta, ou Revendedores &gt; Editar &gt; Chave de API).</p>
          : <Textarea data-testid="field-whitelist" value={v.whitelist || ""} onChange={(e) => set("whitelist", e.target.value)} placeholder="Vazio = os chamadores permitidos da API. Um IP ou intervalo por linha" /> },
        { key: "enabled", label: "Ativado", type: "toggle", toggleLabel: "Address works" },
        { key: "notes", label: "Observações", type: "textarea" },
      ]}
      columns={[
        { key: "code", label: "Endereço", render: (r) => <span className="inline-flex items-center gap-1"><span className="font-mono text-orange-300" data-testid={`api-code-url-${r.id}`}>{url(r.code)}</span><CopyBtn text={url(r.code)} what="Address" testid={`copy-api-code-${r.id}`} /></span> },
        { key: "kind", label: "Keys", render: (r) => <span data-testid={`api-code-kind-${r.id}`}>{r.kind === "admin" ? "Administrators" : "Resellers"}</span> },
        { key: "whitelist", label: "IPs", render: (r) => <span className="font-mono text-slate-400">{r.kind === "reseller" ? "Per reseller key" : r.whitelist ? r.whitelist.split(/[\s,;]+/).filter(Boolean).length : "API callers"}</span> },
        { key: "notes", label: "Observações", render: (r) => <span className="text-slate-400">{r.notes}</span> },
        { key: "enabled", label: "Estado", render: (r) => <CodeSwitch r={r} endpoint="/admin/api_codes" done={() => setRk((x) => x + 1)} what="Its address stops answering the API." /> },
      ]}
    />
  );
}

export function ApiPage() {
  const toast = useToast();
  const [d, setD] = useState(null);
  const [n, setN] = useState(0);
  useEffect(() => { api("/admin/api_keys").then(setD).catch((e) => toast(e.message, "err")); }, [toast, n]);
  return (
    <div className="space-y-4 rise" data-testid="api-page">
      <PageHead title="API" sub="Keys and addresses of the XC VM compatible APIs. A key is never deleted: turn its API off to refuse it." />
      {d && <ApiSwitches d={d} reload={() => setN((x) => x + 1)} />}
      <ApiCodes />
      {d && (
        <div className="space-y-4" key={n} data-testid="api-keys">
          <ApiKeys d={d} setD={setD} reload={() => setN((x) => x + 1)} />
          <ResellerKeys rows={d.resellers || []} d={d} reload={() => setN((x) => x + 1)} />
        </div>
      )}
    </div>
  );
}

// in the reseller form
export function ResellerApiKey({ id }) {
  const [k, setK] = useState(null);
  useEffect(() => { if (id) api(`/admin/resellers/${id}/api_key`).then(setK).catch(() => {}); }, [id]);
  if (!id) return <p className="text-xs text-slate-400 flex items-center gap-2" data-testid="reseller-api-key-new"><KeyRound className="w-3.5 h-3.5" />Uma chave de API aleatória é criada junto com o revendedor.</p>;
  return k ? <ResellerKey id={id} init={k} /> : null;
}
