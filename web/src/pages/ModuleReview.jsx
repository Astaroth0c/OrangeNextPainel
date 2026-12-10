import { useEffect, useState } from "react";
import { AlertOctagon, AlertTriangle, CheckCircle2, Info, Loader2, Package, ShieldAlert, ShieldCheck, ShieldQuestion, User } from "lucide-react";
import { api, fmt, ghUrl } from "../api";
import { Button, Field, Input, Modal, cx, useToast } from "../ui";

export const WARNING = "This module gets full access to the database (it can read and change every table) and runs its own program on the main server. You are responsible for any problem it causes.";
const LIMIT = "The check spots the obvious risks; it cannot prove that a module is safe. Only install modules from creators you trust.";

const LEVEL = {
  critical: { icon: AlertOctagon, text: "text-rose-300", box: "border-rose-500/40 bg-rose-500/10", label: "Serious risk" },
  warning: { icon: AlertTriangle, text: "text-amber-300", box: "border-amber-500/40 bg-amber-500/10", label: "Para conferir" },
  info: { icon: Info, text: "text-slate-400", box: "border-white/10 bg-white/[0.02]", label: "Informação" },
};

const STEPS = { queued: "Waiting", backup: "Copying the database", files: "Placing the files", database: "Updating the database",
  libraries: "Installing the libraries", start: "Starting the module",
  stop: "Stopping the module", restore: "Restoring the database copy" };

// the creator's nickname, written by the creator in module.json
export function Creator({ name, url, testid }) {
  if (!name) return null;
  const n = <span className="text-slate-300">{name}</span>;
  return (
    <span className="inline-flex items-center gap-1 text-[11px] text-slate-500" data-testid={testid} title="Criador, como escrito no módulo">
      <User className="w-3 h-3" />by {url ? <a href={url} target="_blank" rel="noreferrer" className="hover:underline">{n}</a> : n}
    </span>
  );
}

export function ScanBadge({ m, onOpen }) {
  const s = m.scan || {};
  if (!s.level) return null;
  const [I, cls, t] = s.level === "critical" ? [ShieldAlert, "bg-rose-500/15 text-rose-300", `${s.critical} serious risk${s.critical > 1 ? "s" : ""}`]
    : s.level === "warning" ? [ShieldQuestion, "bg-amber-500/15 text-amber-300", `${s.warnings} to check`] : [ShieldCheck, "bg-emerald-500/15 text-emerald-300", "Checked"];
  return (
    <button type="button" onClick={() => onOpen(m)} title="Verificação de segurança feita na instalação" data-testid={`module-scan-${m.id}`}
      className={cx("inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded", cls)}><I className="w-3 h-3" />{t}</button>
  );
}

function Verdict({ r }) {
  const v = r.level === "critical"
    ? ["border-rose-500/40 bg-rose-500/10 text-rose-200", ShieldAlert, `Serious risks found (${r.critical}). This module could damage the panel or the server.`]
    : r.level === "warning" ? ["border-amber-500/40 bg-amber-500/10 text-amber-200", ShieldQuestion, `${r.warnings} point${r.warnings > 1 ? "s" : ""} to check before installing.`]
      : ["border-emerald-500/40 bg-emerald-500/10 text-emerald-200", ShieldCheck, "Nothing dangerous found."];
  const I = v[1];
  return (
    <div className={cx("p-3 rounded-md border text-[12px]", v[0])} data-testid="module-verdict" data-level={r.level}>
      <div className="font-semibold flex items-center gap-1.5"><I className="w-4 h-4" />{v[2]}</div>
      <div className="mt-1 opacity-80">{LIMIT}</div>
    </div>
  );
}

function RiskRow({ x, i }) {
  const L = LEVEL[x.level] || LEVEL.info;
  return (
    <div className={cx("px-3 py-2 rounded-md border text-[12px]", L.box)} data-testid={`module-risk-${i}`} data-level={x.level} data-code={x.code}>
      <div className="flex items-start gap-2">
        <L.icon className={cx("w-3.5 h-3.5 mt-0.5 shrink-0", L.text)} />
        <span className="flex-1 text-slate-100">{x.title}</span>
        {x.new && <span className="text-[10px] px-1.5 rounded bg-orange-500/20 text-orange-200" data-testid={`module-risk-new-${i}`}>new</span>}
        <span className="font-mono text-[10px] text-slate-500 whitespace-nowrap">{x.file}{x.line ? `:${x.line}` : ""}{x.count > 1 ? ` · ${x.count}×` : ""}</span>
      </div>
      {x.excerpt && <pre className="mt-1 ml-5 text-[10.5px] font-mono text-slate-400 whitespace-pre-wrap break-all">{x.excerpt}</pre>}
    </div>
  );
}

function Changes({ d }) {
  const [open, setOpen] = useState(false);
  const c = d.counts || {};
  const list = [["added", "+", "text-emerald-300"], ["changed", "~", "text-amber-300"], ["removed", "−", "text-rose-300"]];
  return (
    <div className="text-[12px] text-slate-300" data-testid="module-diff">
      <button type="button" className="hover:underline" onClick={() => setOpen(!open)} data-testid="module-diff-toggle">
        Changes since v{d.from_version}: {c.added || 0} added, {c.changed || 0} changed, {c.removed || 0} removed {open ? "▾" : "▸"}</button>
      {open && <div className="mt-1 max-h-40 overflow-auto font-mono text-[10.5px]">{list.map(([k, s, cl]) => (d[k] || []).map((f) => <div key={k + f} className={cl}>{s} {f}</div>))}</div>}
    </div>
  );
}

// what the panel installs with the module once the admin confirms (np_moddeps)
function Libraries({ l }) {
  if (!l || (!l.python && !l.node && !(l.system || []).length)) return null;
  const list = (t) => <div className="font-mono text-[11px] text-slate-300 break-all">{t.join(", ")}</div>;
  return (
    <Field label="Bibliotecas instaladas com ele" hint="Instalado pelo painel após sua confirmação, antes do programa dele iniciar" as="div">
      <div className="space-y-2" data-testid="module-libraries">
        {(l.system || []).length > 0 && (
          <div data-testid="module-libs-system">
            <div className="text-[11px] text-slate-500 mb-1 flex items-center gap-1"><Package className="w-3 h-3" />Pacotes do sistema (apt, para todo o servidor)</div>
            <div className="flex flex-wrap gap-1.5">{l.system.map((p) => (
              <span key={p.name} data-testid={`module-lib-system-${p.name}`} data-installed={p.installed ? "1" : "0"}
                className={cx("font-mono text-[10.5px] px-1.5 py-0.5 rounded", p.installed ? "bg-white/5 text-slate-400" : "bg-amber-500/15 text-amber-200")}>
                {p.name}{p.installed ? " · already installed" : ""}{p.why ? ` · ${p.why}` : ""}</span>))}</div>
          </div>)}
        {l.python && <div data-testid="module-libs-python"><div className="text-[11px] text-slate-500 mb-1">Python, from {l.python.file} (in its own folder)</div>{list(l.python.packages)}</div>}
        {l.node && <div data-testid="module-libs-node"><div className="text-[11px] text-slate-500 mb-1">Node.js, from {l.node.file} (in its own folder)</div>{list(l.node.packages)}</div>}
      </div>
    </Field>
  );
}

export function Report({ rv }) {
  const r = rv.report || {};
  const m = rv.module || {};
  return (
    <div className="space-y-3" data-testid="module-report">
      <div className="text-[12px] text-slate-400 space-y-0.5">
        <div className="text-sm text-slate-100 font-medium">{m.name} <span className="font-mono text-[11px] text-slate-500">{rv.installed ? `v${rv.installed} → ` : ""}v{m.version}</span></div>
        <div data-testid="module-review-creator">{m.author ? <Creator name={m.author} url={m.author_url} /> : <span className="text-[11px] text-slate-500">Criador não informado no módulo</span>}</div>
        <div>{m.source === "github" ? <a href={ghUrl(m.repo)} target="_blank" rel="noreferrer" className="text-orange-300">github.com/{m.repo}</a> : "Sent as a .zip"} · {r.files} files{m.description ? ` · ${m.description}` : ""}</div>
      </div>
      <Verdict r={r} />
      {rv.diff && <Changes d={rv.diff} />}
      <div className="space-y-1.5" data-testid="module-risks">{(r.risks || []).map((x, i) => <RiskRow key={i} x={x} i={i} />)}</div>
      {(r.hosts || []).length > 0 && <Field label="Endereços externos que ele contata"><div className="font-mono text-[11px] text-slate-300" data-testid="module-hosts">{r.hosts.join(", ")}</div></Field>}
      <Libraries l={r.libraries} />
      {(rv.migrations || []).length > 0 && <Field label="Mudanças no banco que ele vai executar"><div className="font-mono text-[11px] text-slate-300" data-testid="module-migrations">{rv.migrations.join(", ")}</div></Field>}
      {(r.own_tables || []).length > 0 && <div className="text-[11px] text-slate-500">Its own tables: {r.own_tables.join(", ")}</div>}
    </div>
  );
}

// polls an install / Go back until it is done
export function useJob(job, onEnd) {
  const [st, setSt] = useState(null);
  useEffect(() => {
    if (!job) { setSt(null); return undefined; }
    let stop = false;
    const tick = async () => {
      try {
        const s = await api(`/admin/modules/jobs/${job}`);
        if (stop) return;
        setSt(s);
        if (s.done) onEnd?.(s); else setTimeout(tick, 1000);
      } catch (e) { if (!stop) { setSt({ done: true, error: e.message }); onEnd?.({ error: e.message }); } }
    };
    tick();
    return () => { stop = true; };
  }, [job]); // eslint-disable-line react-hooks/exhaustive-deps
  return st;
}

export function JobStatus({ st }) {
  if (!st) return null;
  return (
    <div className="flex items-center gap-2 text-[12px] text-slate-300" data-testid="module-job-status" data-done={st.done ? "1" : "0"}>
      {st.done ? (st.error ? <AlertOctagon className="w-4 h-4 text-rose-300" /> : <CheckCircle2 className="w-4 h-4 text-emerald-300" />) : <Loader2 className="w-4 h-4 animate-spin" />}
      <span>{st.done ? (st.error || "Done") : `${STEPS[st.step] || st.step}…`}</span>
    </div>
  );
}

// installing, updating, turning on, Go back: the admin's password again
export function Unlock({ pw, setPw }) {
  return (
    <div data-testid="module-unlock">
      <Field label="Sua senha" hint="Perguntado de novo antes de um módulo rodar no servidor">
        <Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" data-testid="module-password" />
      </Field>
    </div>
  );
}

const nameOk = (t, m) => !!t.trim() && [m.id, m.name.trim().toLowerCase()].includes(t.trim().toLowerCase());

// step 2: the report, the admin accepts (and types the name when there are serious risks), then the install runs
export function ReviewModal({ rv, onClose, onDone }) {
  const toast = useToast();
  const [ok, setOk] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState(null);
  const [pw, setPw] = useState("");
  useEffect(() => { setOk(false); setTyped(""); setJob(null); setBusy(false); setPw(""); }, [rv]);
  const st = useJob(job, (s) => {
    setBusy(false);
    if (s.error) toast(s.error, "err");
    else {
      const bad = s.result.libraries?.ok === false;
      toast(`${s.result.name} ${s.result.version} ${s.result.updated ? "updated" : "installed"}${bad ? ", but some libraries failed: see Libraries on its row" : ""}`, bad ? "err" : undefined);
      onDone(); onClose();
    }
  });
  if (!rv) return null;
  const m = rv.module;
  const cancel = () => { if (!job) api("/admin/modules/discard", { method: "POST", body: { token: rv.token } }).catch(() => {}); onClose(); };
  const go = async () => {
    setBusy(true);
    try { const r = await api("/admin/modules/install", { method: "POST", body: { token: rv.token, accept: ok, confirm: typed, password: pw } }); setJob(r.job); } catch (e) { setBusy(false); toast(e.message, "err"); }
  };
  const ready = ok && (!rv.needs_name || nameOk(typed, m)) && !!pw && !job;
  const crit = rv.needs_name;
  return (
    <Modal open onClose={job && !st?.done ? () => {} : cancel} wide title={`${rv.installed ? "Update" : "Install"} ${m.name}: safety check`} testid="module-review-modal"
      footer={<><JobStatus st={st} /><span className="flex-1" /><Button onClick={cancel} disabled={!!job && !st?.done} data-testid="module-review-cancel">Cancelar</Button>
        <Button variant={crit ? "danger" : "primary"} loading={busy} disabled={!ready} onClick={go} data-testid="module-review-install">{crit ? "Install anyway" : rv.installed ? "Update" : "Install"}</Button></>}>
      <Report rv={rv} />
      <div className="text-[11px] text-slate-500" data-testid="module-backup-note">Uma cópia do banco é feita antes. Se algo der errado, <b>Voltar</b> in the module's row restores it with the previous files.</div>
      <label className="flex items-start gap-2 p-3 rounded-md border border-amber-500/30 bg-amber-500/10 text-[12px] text-amber-200 cursor-pointer" data-testid="module-warning">
        <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} className="mt-0.5" data-testid="module-accept-checkbox" />
        <span><AlertTriangle className="w-3.5 h-3.5 inline -mt-0.5 mr-1" />{WARNING} I understand.</span>
      </label>
      {crit && (
        <Field label={`Serious risks: type ${m.name} to install it anyway`}>
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={m.name} data-testid="module-confirm-name" />
        </Field>
      )}
      <Unlock pw={pw} setPw={setPw} />
    </Modal>
  );
}

// the report kept from the install (module row badge)
export function ReportModal({ m, onClose }) {
  if (!m) return null;
  const rv = { module: { ...m }, report: m.scan || {} };
  return (
    <Modal open onClose={onClose} wide title={`Safety check · ${m.name}`} testid="module-report-modal">
      <div className="text-[11px] text-slate-500">Made at install of v{m.version}{m.scan?.scanned_at ? `, ${fmt.dateTime(m.scan.scanned_at)}` : ""}.</div>
      <Report rv={rv} />
    </Modal>
  );
}
