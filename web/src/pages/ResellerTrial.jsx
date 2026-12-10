import { useEffect, useState } from "react";
import { FlaskConical } from "lucide-react";
import { api } from "../api";
import { useAuth } from "../App";
import { Button, Field, Input, Modal, Select, useToast } from "../ui";

// Generate trial: the trial package already chosen, name and password made for you, an optional note (e.g. the customer's email)
export function TrialButton({ onCreated }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button icon={FlaskConical} onClick={() => setOpen(true)} data-testid="reseller-trial-btn">Gerar teste</Button>
      {open && <TrialModal onClose={() => setOpen(false)} onCreated={(l) => { setOpen(false); onCreated(l); }} />}
    </>
  );
}

const label = (x) => `${x.name} · ${hours(x.trial_hours)} · ${x.max_connections} conn.`;
const hours = (h) => (h % 24 === 0 && h >= 24 ? `${h / 24} day${h > 24 ? "s" : ""}` : `${h} hour${h > 1 ? "s" : ""}`);

function TrialModal({ onClose, onCreated }) {
  const toast = useToast();
  const { refresh } = useAuth();
  const [pk, setPk] = useState(null);
  const [me, setMe] = useState(null);
  const [f, setF] = useState({ package_id: "", notes: "" });
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api("/reseller/packages").then((all) => {
      const t = all.filter((p) => p.is_trial);
      setPk(t);
      if (t.length) setF((x) => ({ ...x, package_id: String(t[0].id) }));
    }).catch(() => setPk([]));
    api("/reseller/me").then(setMe).catch(() => {});
  }, []);
  const g = me?.group || {};
  const used = me?.stats?.trials_used ?? 0;
  const why = !pk ? null : !pk.length ? "No trial package is available to you. Ask the administrator."
    : me?.trials_disabled ? "Trials are currently disabled."
      : me && used >= (g.trials_allowed ?? 0) ? `Trial limit reached for this ${g.trials_period || "day"}.` : null;
  const go = async () => {
    setBusy(true);
    try {
      const body = { package_id: Number(f.package_id), ...(f.notes.trim() ? { notes: f.notes.trim() } : {}) };
      const l = await api("/reseller/lines", { method: "POST", body });
      refresh();
      toast("Trial ready");
      onCreated(l);
    } catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  const p = (pk || []).find((x) => String(x.id) === f.package_id);
  return (
    <Modal open onClose={onClose} title="Gerar teste" testid="trial-modal"
      footer={<><Button onClick={onClose} data-testid="trial-cancel-btn">Cancelar</Button>
        <Button variant="primary" icon={FlaskConical} loading={busy} disabled={!!why || !p} onClick={go} data-testid="trial-generate-btn">Gerar teste</Button></>}>
      {me && <p className="text-xs text-slate-400" data-testid="trial-usage">{used} of {g.trials_allowed ?? 0} trials used this {g.trials_period || "day"} · free, no credits</p>}
      {why && <p className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-200" data-testid="trial-blocked">{why}</p>}
      {pk && pk.length > 0 && (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (!why && p && !busy) go(); }}>
          {pk.length === 1 ? (
            <div className="rounded-md border border-white/10 bg-white/[0.03] px-3 py-2" data-testid="trial-package-summary">
              <p className="text-[11px] uppercase tracking-wider text-slate-500">Pacote de teste</p>
              <p className="text-sm text-slate-100">{label(pk[0])}</p>
            </div>
          ) : (
            <Field label="Pacote de teste">
              <Select data-testid="trial-package-select" value={f.package_id} onChange={(e) => setF({ ...f, package_id: e.target.value })}
                options={pk.map((x) => ({ value: String(x.id), label: label(x) }))} />
            </Field>
          )}
          <Field label="Observação (opcional)" hint="Usuário e senha são criados para você.">
            <Input data-testid="trial-note-input" autoFocus value={f.notes} maxLength={500} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="E-mail ou nome do cliente" />
          </Field>
        </form>
      )}
    </Modal>
  );
}
