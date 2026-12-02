import { useEffect, useState } from "react";
import { Ban, CheckCircle2, ChevronDown, Crosshair, RefreshCw, Save, ShieldAlert, ShieldCheck, ShieldOff, Stethoscope, Trash2 } from "lucide-react";
import { api, fmt } from "../api";
import { FormFields, useLookups } from "../Resource";
import { LogTable } from "./Logs";
import { Button, Card, Field, IconBtn, Input, PageHead, cx, usePoll, useToast } from "../ui";

export const KINDS = {
  sqli: "SQL injection", xss: "Script injection (XSS)", traversal: "File access (path traversal)", cmd: "Command injection",
  scanner: "Attack tool", probe: "Secret file probe", flood404: "Page scanning", denied: "Session guessing", banned_ip: "Banned IP retrying",
  auth_flood: "Wrong logins (apps)", bruteforce: "Brute force", login_failed: "Wrong panel password", login_flood: "Panel login flood",
  admin_ip: "Admin IP not allowed", forbidden_area: "Area not allowed", manual: "Banned by an admin",
};
const ACT = { banned: "bg-rose-500/10 text-rose-300 border-rose-500/30", blocked: "bg-amber-500/10 text-amber-300 border-amber-500/30",
  logged: "bg-slate-500/10 text-slate-400 border-slate-500/30" };

const Badge = ({ cls, children, testid }) => <span data-testid={testid} className={cx("inline-flex px-1.5 py-0.5 rounded border text-[11px] font-mono", cls)}>{children}</span>;
const H2 = ({ icon: Icon, tone, children }) => <h2 className="font-mono text-sm font-semibold flex items-center gap-2"><Icon className={cx("w-4 h-4", tone)} />{children}</h2>;

// attack payloads are shown as plain text (React escapes them), never as HTML
const COLS = [
  { key: "last_at", label: "Last seen", render: (r) => <span className="font-mono text-slate-400" title={`First seen ${fmt.dateTime(r.created_at)}`}>{fmt.dateTime(r.last_at)}</span> },
  { key: "ip", label: "IP", render: (r) => <span className="font-mono text-slate-200" data-testid={`sec-ip-${r.id}`}>{r.ip}{r.country && <span className="ml-1.5 text-[10px] text-slate-500">{r.country}</span>}</span> },
  { key: "kind", label: "Attack", render: (r) => <span className="text-slate-200" data-testid={`sec-kind-${r.id}`}>{KINDS[r.kind] || r.kind}{r.rule && <span className="block text-[10px] font-mono text-slate-500">{r.rule}</span>}</span> },
  { key: "action", label: "Result", render: (r) => <Badge cls={ACT[r.action] || ACT.logged} testid={`sec-action-${r.id}`}>{r.action}</Badge> },
  { key: "hits", label: "Hits", render: (r) => <span className="font-mono">{r.hits}</span> },
  { key: "path", label: "Request", className: "max-w-[380px] truncate", render: (r) => (
    <span className="font-mono text-[11px] text-slate-400" title={`${r.method} ${r.path}\n${r.detail}`}>{r.method} {r.path || "—"}
      {r.detail && <span className="block text-slate-500 truncate">{r.detail}</span>}</span>) },
  { key: "ua", label: "User agent", className: "max-w-[200px] truncate", render: (r) => <span className="font-mono text-[11px] text-slate-500" title={r.ua}>{r.ua || "—"}</span> },
  { key: "server_name", label: "Server", render: (r) => <span className="font-mono text-[11px] text-slate-500">{r.server_name || "—"}</span> },
];
const FILTERS = [
  { key: "kind", label: "All attacks", options: Object.entries(KINDS).map(([value, label]) => ({ value, label })) },
  { key: "action", label: "All results", options: ["banned", "blocked", "logged"].map((x) => ({ value: x, label: x })) },
  { key: "server_id", label: "All servers", options: (l) => (l.servers || []).map((s) => ({ value: s.id, label: s.name })) },
];

function Stat({ label, value, icon: Icon, tone, testid }) {
  return (
    <Card className="p-4 transition-colors hover:border-white/20" data-testid={testid}>
      <div className="flex items-center justify-between text-[11px] uppercase tracking-wider text-slate-500">{label}<Icon className={cx("w-4 h-4", tone)} /></div>
      <div className="mt-2 font-mono text-2xl font-semibold text-slate-100" data-testid={`${testid}-value`}>{value}</div>
    </Card>
  );
}

function Activity({ s }) {
  const h = s.hourly || [];
  const top = Math.max(1, ...h);
  const kinds = s.by_kind || [];
  return (
    <Card className="p-5 lg:col-span-2 space-y-4" data-testid="security-activity">
      <H2 icon={Crosshair} tone="text-rose-300">Attacks, last 24 hours</H2>
      <div className="flex items-end gap-1 h-28 border-b border-white/10" data-testid="security-hourly">
        {h.map((v, i) => <div key={i} title={`${v} hit(s)`} className="flex-1 rounded-t bg-rose-500/50 hover:bg-rose-400 transition-colors" style={{ height: `${Math.max(2, (v / top) * 100)}%` }} />)}
      </div>
      {kinds.length === 0 ? <p className="text-[11px] text-slate-500" data-testid="security-no-attack">No attack in the last 24 hours.</p> : (
        <div className="flex flex-wrap gap-2">
          {kinds.map((k) => (
            <span key={k.kind} data-testid={`security-kind-${k.kind}`} className="px-2 py-1 rounded-md bg-white/5 text-[11px] text-slate-300">
              {KINDS[k.kind] || k.kind} <b className="font-mono text-slate-100">{k.hits}</b> <span className="text-slate-500">· {k.ips} IP</span>
            </span>
          ))}
        </div>
      )}
    </Card>
  );
}

function TopIps({ s, ban, unban }) {
  const banned = new Set((s.bans || []).map((b) => b.ip));
  const rows = s.top_ips || [];
  return (
    <Card className="p-5 space-y-3" data-testid="security-top-ips">
      <H2 icon={ShieldAlert} tone="text-amber-300">Most active attackers (24 h)</H2>
      {rows.length === 0 ? <p className="text-[11px] text-slate-500">Nobody yet.</p> : (
        <div className="divide-y divide-white/5">
          {rows.map((r) => (
            <div key={r.ip} className="flex items-center justify-between gap-2 py-1.5" data-testid={`top-ip-${r.ip}`}>
              <span className="min-w-0">
                <span className="font-mono text-xs text-slate-200">{r.ip}</span>{r.country && <span className="ml-1.5 text-[10px] text-slate-500">{r.country}</span>}
                <span className="block text-[10px] text-slate-500 truncate">{(r.kinds || []).map((k) => KINDS[k] || k).join(", ")}</span>
              </span>
              <span className="flex items-center gap-2 shrink-0">
                <span className="font-mono text-[11px] text-slate-400">{r.hits}</span>
                {banned.has(r.ip)
                  ? <IconBtn icon={Trash2} title="Unban" onClick={() => unban(r.ip)} data-testid={`top-ip-unban-${r.ip}`} />
                  : <IconBtn icon={Ban} tone="danger" title="Ban 24 h" onClick={() => ban(r.ip, 1440)} data-testid={`top-ip-ban-${r.ip}`} />}
              </span>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

function Bans({ s, ban, unban }) {
  const [f, setF] = useState({ ip: "", minutes: 60 });
  const rows = s.bans || [];
  return (
    <Card className="p-5 space-y-4" data-testid="security-bans">
      <H2 icon={Ban} tone="text-rose-300">Banned IPs ({rows.length})</H2>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="IP address" className="flex-1 min-w-[160px]"><Input data-testid="ban-ip-input" value={f.ip} placeholder="203.0.113.5" onChange={(e) => setF({ ...f, ip: e.target.value })} /></Field>
        <Field label="Minutes" className="w-24"><Input data-testid="ban-minutes-input" type="number" value={f.minutes} onChange={(e) => setF({ ...f, minutes: Number(e.target.value) })} /></Field>
        <Button variant="danger" icon={Ban} data-testid="ban-submit-btn" onClick={async () => { if (await ban(f.ip.trim(), f.minutes)) setF({ ...f, ip: "" }); }}>Ban</Button>
      </div>
      {rows.length === 0 ? <p className="text-[11px] text-slate-500" data-testid="bans-empty">No IP is banned right now.</p> : (
        <div className="divide-y divide-white/5 max-h-72 overflow-y-auto">
          {rows.map((r) => (
            <div key={r.ip} className="flex items-center justify-between py-1.5" data-testid={`ban-row-${r.ip}`}>
              <span><span className="font-mono text-xs">{r.ip}</span><span className="ml-2 text-[11px] text-slate-500">{KINDS[r.reason] || r.reason}</span></span>
              <span className="flex items-center gap-3"><span className="font-mono text-[11px] text-slate-500">{fmt.dur(r.ttl)} left</span>
                <IconBtn icon={Trash2} tone="danger" title="Unban" onClick={() => unban(r.ip)} data-testid={`unban-btn-${r.ip}`} /></span>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

const T = (key, label, hint) => ({ key, label, hint, type: "toggle" });
const N = (key, label, hint) => ({ key, label, hint, type: "number" });
const FIELDS = [
  T("waf_enabled", "Attack protection", "Every request to the panel, the API, apps and streams is checked, on every server"),
  { key: "waf_mode", label: "When an attack is seen", type: "select", stringValue: true, noEmpty: true,
    options: [{ value: "block", label: "Block it and ban the IP everywhere" }, { value: "log", label: "Log only (nothing blocked)" }] },
  T("waf_sqli", "SQL injection"), T("waf_xss", "Script injection (XSS)"), T("waf_traversal", "File access (path traversal)"), T("waf_cmd", "Command injection"),
  T("waf_scanners", "Attack tools", "sqlmap, Nikto, Nmap, Nuclei, WPScan…"), T("waf_probes", "Secret file probes", ".env, .git, wp-login, phpMyAdmin, database dumps…"),
  N("waf_ban_minutes", "Ban duration (minutes)"), N("keep_security_days", "Keep the security log (days)"),
  N("waf_404_limit", "Missing pages before a ban", "Per IP within 60 s. 0 = off."), N("waf_denied_limit", "Refused API calls before a ban", "Wrong or stolen panel sessions, per IP within 60 s. 0 = off."),
  { key: "waf_whitelist", label: "Never block these IPs", type: "textarea",
    hint: "One IP or CIDR per line. Your servers and the \"Never block\" and \"Allowed admin IPs\" lists of Settings > Security are never blocked either." },
];

function Protection({ s, saved }) {
  const toast = useToast();
  const [v, setV] = useState(s.settings || {});
  const [busy, setBusy] = useState(false);
  useEffect(() => setV(s.settings || {}), [s.settings]);
  const save = async () => {
    setBusy(true);
    try { await api("/admin/security/settings", { method: "PUT", body: v }); toast("Protection saved (every server applies it within seconds)"); saved(); } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  return (
    <Card className="p-5 space-y-4" data-testid="security-settings">
      <H2 icon={ShieldCheck} tone="text-emerald-300">Protection</H2>
      <FormFields fields={FIELDS} value={v} set={(k, x) => setV({ ...v, [k]: x })} />
      <div className="flex justify-end"><Button variant="primary" icon={Save} loading={busy} onClick={save} data-testid="security-save-btn">Save</Button></div>
    </Card>
  );
}

const LEVEL = {
  high: ["Serious", "bg-rose-500/10 text-rose-300 border-rose-500/30"],
  medium: ["To fix", "bg-amber-500/10 text-amber-300 border-amber-500/30"],
  low: ["Advice", "bg-sky-500/10 text-sky-300 border-sky-500/30"],
};

function Finding({ x, i }) {
  const [label, cls] = LEVEL[x.level] || LEVEL.low;
  return (
    <li className="flex gap-3 py-2.5 border-b border-white/5 last:border-0" data-testid={`finding-${i}`}>
      <Badge cls={cx("h-fit shrink-0 w-16 justify-center", cls)} testid={`finding-level-${i}`}>{label}</Badge>
      <div className="min-w-0">
        <div className="text-sm text-slate-100" data-testid={`finding-title-${i}`}>{x.title}</div>
        {x.detail && <div className="text-xs text-slate-500 mt-0.5">{x.detail}</div>}
      </div>
    </li>
  );
}

function Checkup() {
  const toast = useToast();
  const [a, setA] = useState(null);
  const [busy, setBusy] = useState(false);
  const [showOk, setShowOk] = useState(false);
  const run = (force) => {
    setBusy(true);
    api("/admin/security/audit", force ? { method: "POST" } : {})
      .then((r) => {
        setA(r);
        if (force) {
          const n = (r.findings || []).filter((x) => x.level !== "ok").length;
          toast(n ? `Checkup done: ${n} point(s) to look at` : "Checkup done: no problem found");
        }
      })
      .catch((e) => toast(e.message, "err"))
      .finally(() => setBusy(false));
  };
  useEffect(() => run(false), []);
  const all = a?.findings || [];
  const bad = all.filter((x) => x.level !== "ok");
  const ok = all.filter((x) => x.level === "ok");
  return (
    <Card className="p-5 space-y-3" data-testid="security-checkup">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <H2 icon={Stethoscope} tone="text-sky-300">Security checkup</H2>
        <div className="flex items-center gap-3">
          {a && <span className="text-[11px] font-mono text-slate-500" data-testid="checkup-time">checked {fmt.dateTime(a.checked_at)}</span>}
          <Button icon={RefreshCw} loading={busy} onClick={() => run(true)} data-testid="checkup-run-btn">{busy ? "Checking…" : "Run checkup"}</Button>
        </div>
      </div>
      <p className="text-xs text-slate-500">Looks for weak spots on the panel and on every server (settings, passwords, leaks on the public addresses, database and internal ports). It only reports: nothing is changed.</p>
      {!a ? <div className="text-xs text-slate-500" data-testid="checkup-loading">Checking… (up to 30 s)</div>
        : bad.length === 0 ? <div className="flex items-center gap-2 text-sm text-emerald-300" data-testid="checkup-all-ok"><CheckCircle2 className="w-4 h-4" />No problem found</div>
        : <ul data-testid="checkup-findings">{bad.map((x, i) => <Finding key={i} x={x} i={i} />)}</ul>}
      {ok.length > 0 && (
        <button type="button" onClick={() => setShowOk(!showOk)} data-testid="checkup-toggle-ok" className="flex items-center gap-1 text-xs text-emerald-300/80 hover:text-emerald-300 transition-colors">
          <ChevronDown className={cx("w-3.5 h-3.5 transition-transform", showOk && "rotate-180")} />{ok.length} checks passed
        </button>
      )}
      {showOk && (
        <ul className="grid md:grid-cols-2 gap-x-6 gap-y-1" data-testid="checkup-passed">
          {ok.map((x, i) => <li key={i} className="flex items-start gap-2 text-xs text-slate-400"><CheckCircle2 className="w-3.5 h-3.5 mt-0.5 shrink-0 text-emerald-400" /><span>{x.title}{x.detail && <span className="text-slate-600"> · {x.detail}</span>}</span></li>)}
        </ul>
      )}
    </Card>
  );
}

export default function Security() {
  const toast = useToast();
  const [lk] = useLookups();
  const [s, setS] = useState(null);
  const [tick, setTick] = useState(0);
  const load = () => api("/admin/security").then(setS).catch((e) => toast(e.message, "err"));
  usePoll(load, 15000);
  const reload = () => { load(); setTick((t) => t + 1); };
  const ban = async (ip, minutes) => {
    try { await api("/admin/security/ban", { method: "POST", body: { ip, minutes } }); toast(`${ip} banned on every server`); reload(); return true; } catch (e) { toast(e.message, "err"); return false; }
  };
  const unban = async (ip) => {
    try { await api(`/admin/bans/${encodeURIComponent(ip)}`, { method: "DELETE" }); toast(`${ip} unbanned`); reload(); } catch (e) { toast(e.message, "err"); }
  };
  if (!s) return <div className="text-xs text-slate-500" data-testid="security-loading">Loading…</div>;
  const on = s.settings?.waf_enabled;
  const block = on && s.settings?.waf_mode !== "log";
  return (
    <div className="space-y-4 rise" data-testid="security-page">
      <PageHead title="Security Center" sub="Attacks on the panel, the API, apps and streams are blocked on every server, and everything is written here">
        <span data-testid="security-status" className={cx("inline-flex items-center gap-1.5 h-8 px-3 rounded-md border text-xs font-semibold",
          block ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300" : on ? "border-amber-500/30 bg-amber-500/10 text-amber-300" : "border-rose-500/30 bg-rose-500/10 text-rose-300")}>
          {block ? <ShieldCheck className="w-4 h-4" /> : <ShieldOff className="w-4 h-4" />}{block ? "Protected" : on ? "Log only" : "Protection off"}
        </span>
        <Button icon={RefreshCw} onClick={reload} data-testid="security-refresh-btn">Refresh</Button>
      </PageHead>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat testid="stat-attacks" label="Attack hits (24 h)" value={s.attacks_24h ?? 0} icon={Crosshair} tone="text-rose-300" />
        <Stat testid="stat-banned-now" label="IPs banned now" value={(s.bans || []).length} icon={Ban} tone="text-rose-300" />
        <Stat testid="stat-banned-24h" label="IPs banned (24 h)" value={s.banned_24h ?? 0} icon={ShieldAlert} tone="text-amber-300" />
        <Stat testid="stat-servers" label="Servers protected" value={s.servers_trusted ?? 0} icon={ShieldCheck} tone="text-emerald-300" />
      </div>
      <Checkup />
      <div className="grid lg:grid-cols-3 gap-4"><Activity s={s} /><TopIps s={s} ban={ban} unban={unban} /></div>
      <Card data-testid="security-log">
        <div className="px-4 pt-4"><H2 icon={ShieldAlert} tone="text-blue-300">Security log</H2></div>
        <LogTable key={tick} base="/admin/security" kind="events" columns={COLS} filters={FILTERS} lookups={lk} testid="security" />
      </Card>
      <div className="grid lg:grid-cols-2 gap-4"><Bans s={s} ban={ban} unban={unban} /><Protection s={s} saved={reload} /></div>
    </div>
  );
}
