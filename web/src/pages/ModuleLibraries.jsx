import { useEffect, useState } from "react";
import { AlertOctagon, CheckCircle2, Package } from "lucide-react";
import { api, fmt } from "../api";
import { Button, Modal, cx, useToast } from "../ui";
import { JobStatus, Unlock, useJob } from "./ModuleReview";

const KIND = { system: "System packages (apt)", python: "Python libraries", node: "Node.js libraries", check: "Reading what it needs" };

// the libraries installed with the module (np_moddeps): shown on its row when it has some
export function LibsBadge({ m, onOpen }) {
  const l = m.libraries || {};
  if (!(l.steps || []).length) return null;
  return (
    <button type="button" onClick={() => onOpen(m)} title="Bibliotecas instaladas com o módulo" data-testid={`module-libs-${m.id}`} data-ok={l.ok ? "1" : "0"}
      className={cx("inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded transition-colors", l.ok ? "bg-white/5 text-slate-300 hover:bg-white/10" : "bg-rose-500/15 text-rose-300 hover:bg-rose-500/25")}>
      <Package className="w-3 h-3" />{l.ok ? "Libraries" : "Libraries failed"}</button>
  );
}

function StepRow({ s }) {
  return (
    <div className={cx("px-3 py-2 rounded-md border text-[12px]", s.ok ? "border-emerald-500/30 bg-emerald-500/5" : "border-rose-500/40 bg-rose-500/10")}
      data-testid={`module-libs-step-${s.kind}`} data-ok={s.ok ? "1" : "0"}>
      <div className="flex items-center gap-2 text-slate-100">
        {s.ok ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-300" /> : <AlertOctagon className="w-3.5 h-3.5 text-rose-300" />}{KIND[s.kind] || s.kind}</div>
      {s.detail && <div className="mt-1 ml-5 font-mono text-[10.5px] text-slate-400 break-all">{s.detail}</div>}
    </div>
  );
}

// what was installed, what failed and why; a full administrator can install them again
export function LibrariesModal({ m, full, onClose, onDone }) {
  const toast = useToast();
  const [pw, setPw] = useState("");
  const [job, setJob] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setPw(""); setJob(null); setBusy(false); }, [m]);
  const st = useJob(job, (s) => {
    setBusy(false);
    if (s.error) { toast(s.error, "err"); return; }
    const ok = s.result.libraries?.ok !== false;
    toast(ok ? `${m.name}: libraries installed` : `${m.name}: some libraries failed again`, ok ? undefined : "err");
    onDone(); onClose();
  });
  if (!m) return null;
  const l = m.libraries || {};
  const go = async () => {
    setBusy(true);
    try { setJob((await api(`/admin/modules/${m.id}/libraries`, { method: "POST", body: { password: pw } })).job); } catch (e) { setBusy(false); toast(e.message, "err"); }
  };
  return (
    <Modal open onClose={job && !st?.done ? () => {} : onClose} title={`Libraries · ${m.name}`} testid="module-libs-modal"
      footer={<><JobStatus st={st} /><span className="flex-1" /><Button onClick={onClose} disabled={!!job && !st?.done} data-testid="module-libs-close">Fechar</Button>
        {full && <Button variant="primary" loading={busy} disabled={!!job || !pw} onClick={go} data-testid="module-libs-retry">Instalar novamente</Button>}</>}>
      <p className="text-[11px] text-slate-500" data-testid="module-libs-when">{l.at ? `Installed on ${fmt.dateTime(l.at)}. ` : ""}Each line of the install is in the program log.</p>
      <div className="space-y-1.5" data-testid="module-libs-steps">{(l.steps || []).map((s, i) => <StepRow key={i} s={s} />)}</div>
      {full && <Unlock pw={pw} setPw={setPw} />}
    </Modal>
  );
}
