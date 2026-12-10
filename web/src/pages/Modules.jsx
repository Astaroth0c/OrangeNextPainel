import { useCallback, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { GitBranch, Upload, RefreshCw, Settings2, ScrollText, Trash2, Puzzle, ArrowUpCircle, History, ShieldCheck, Download, BookOpen } from "lucide-react";
import { api, auth, fmt, ghUrl } from "../api";
import { Button, Card, Field, IconBtn, Input, Modal, PageHead, Status, Toggle, cx, useToast } from "../ui";
import { useUrlAction } from "../urlAction";
import { Creator, JobStatus, ReportModal, ReviewModal, ScanBadge, Unlock, useJob } from "./ModuleReview";
import { useAuth } from "../App";
import { can } from "../perms";
import { ModuleView } from "../moduleUi";
import { ModuleMarket } from "./ModuleMarket";
import { LibrariesModal, LibsBadge } from "./ModuleLibraries";

async function uploadZip(file) {
  const r = await fetch("/api/admin/modules/upload", { method: "POST", headers: { Authorization: "Bearer " + auth.token, "Content-Type": "application/zip" }, body: file });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `Upload failed (${r.status})`);
  return d;
}

// step 1: send the module, the panel checks it (nothing is installed yet)
function InstallModal({ open, onClose, onReview }) {
  const toast = useToast();
  const [tab, setTab] = useState("zip");
  const [file, setFile] = useState(null);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setFile(null); setUrl(""); } }, [open]);
  const go = async () => {
    setBusy(true);
    try {
      onReview(tab === "zip" ? await uploadZip(file) : await api("/admin/modules/github", { method: "POST", body: { url } }));
      onClose();
    } catch (e) { toast(e.message, "err"); } finally { setBusy(false); }
  };
  const ready = tab === "zip" ? !!file : !!url.trim();
  return (
    <Modal open={open} onClose={onClose} title="Instalar um módulo" testid="module-install-modal"
      footer={<><Button onClick={onClose} data-testid="module-install-cancel">Cancelar</Button><Button variant="primary" icon={ShieldCheck} loading={busy} disabled={!ready} onClick={go} data-testid="module-check-btn">Verificar o módulo</Button></>}>
      <div className="flex gap-2 mb-4">
        {[["zip", "Send a .zip", Upload], ["github", "From GitHub", GitBranch]].map(([k, l, I]) => (
          <button key={k} type="button" onClick={() => setTab(k)} data-testid={`module-install-tab-${k}`}
            className={cx("h-8 px-3 rounded-md text-xs border inline-flex items-center gap-1.5", tab === k ? "border-orange-500/50 text-orange-200 bg-orange-600/15" : "border-white/10 text-slate-400")}><I className="w-3.5 h-3.5" />{l}</button>
        ))}
      </div>
      {tab === "zip" ? (
        <Field label="Módulo (.zip, máx. 30 MB)" hint="Enviar o .zip de um módulo já instalado o atualiza (as configurações e os dados dele são mantidos)">
          <input type="file" accept=".zip,application/zip" onChange={(e) => setFile(e.target.files?.[0] || null)} data-testid="module-zip-input" className="text-xs text-slate-300" />
        </Field>
      ) : (
        <Field label="Repositório do GitHub" hint="Repositório público com module.json. O release mais recente é instalado (ou o branch principal); o painel verifica atualizações a cada 6 horas">
          <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://github.com/owner/module" data-testid="module-github-input" />
        </Field>
      )}
      <p className="mt-4 text-[11px] text-slate-500">O painel primeiro verifica o módulo (mudanças de banco arriscadas, comandos do sistema, código oculto, endereços externos) e mostra o relatório. Nada é instalado antes de você confirmar.</p>
    </Modal>
  );
}

async function downloadExample() {
  const r = await fetch("/api/admin/modules/example/zip", { headers: { Authorization: "Bearer " + auth.token } });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `Download failed (${r.status})`);
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(await r.blob()), download: "nexpanel-module-example-notes.zip" });
  a.click();
  URL.revokeObjectURL(a.href);
}

const DOCS = "https://github.com/Mightyjay396/nexpanel/tree/main/examples/modules";

// the example module shipped with the panel: installed only on request, through the usual check
function ExampleCard({ rows, onReview }) {
  const toast = useToast();
  const [ex, setEx] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api("/admin/modules/example").then(setEx).catch(() => {}); }, [rows]);
  if (!ex?.available) return null;
  const installed = rows?.some((m) => m.id === ex.id);
  const check = async () => { setBusy(true); try { onReview(await api("/admin/modules/example/review", { method: "POST" })); } catch (e) { toast(e.message, "err"); } finally { setBusy(false); } };
  return (
    <Card className="mt-4 p-4" data-testid="module-example-card">
      <div className="flex items-start gap-3">
        <BookOpen className="w-6 h-6 text-amber-300 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="text-sm text-slate-100 font-medium flex flex-wrap items-baseline gap-x-2">Example module for developers <span className="font-mono text-[11px] text-slate-500" data-testid="module-example-version">{ex.name} v{ex.version}</span></div>
          <p className="text-[11px] text-slate-400 mt-0.5">Todas as partes de um módulo, comentadas: tabelas próprias, página no menu, configurações, programa próprio, tarefa agendada e eventos do painel. Instale para ver funcionando, baixe para criar o seu; leia o README.md dele.</p>
        </div>
      </div>
      <div className="mt-3 sm:pl-9 flex flex-wrap items-center gap-2">
      {installed ? <span className="text-[11px] text-emerald-300" data-testid="module-example-installed">Installed (v{ex.installed})</span>
        : <Button variant="primary" icon={ShieldCheck} loading={busy} onClick={check} data-testid="module-example-install">Instalar o exemplo</Button>}
      <Button icon={Download} onClick={() => downloadExample().catch((e) => toast(e.message, "err"))} data-testid="module-example-download">Baixar .zip</Button>
      <a href={DOCS} target="_blank" rel="noreferrer" className="text-[11px] text-orange-300 hover:underline" data-testid="module-example-docs">Guia de módulos</a>
      </div>
    </Card>
  );
}

function SettingsModal({ m, onClose, onSaved }) {
  const toast = useToast();
  const [v, setV] = useState({});
  useEffect(() => { if (m) setV({ ...(m.settings || {}) }); }, [m]);
  const defs = m?.manifest?.settings || [];
  const save = async () => {
    try { await api(`/admin/modules/${m.id}/settings`, { method: "PUT", body: { settings: v } }); toast("Settings saved, the module restarted"); onSaved(); onClose(); } catch (e) { toast(e.message, "err"); }
  };
  return (
    <Modal open={!!m} onClose={onClose} title={`Settings · ${m?.name || ""}`} testid="module-settings-modal"
      footer={<><Button onClick={onClose}>Cancelar</Button><Button variant="primary" onClick={save} data-testid="module-settings-save">Salvar</Button></>}>
      {defs.length === 0 ? <p className="text-xs text-slate-500">Este módulo não tem configurações.</p> : defs.map((d) => (
        <Field key={d.key} label={d.label || d.key} hint={d.hint}>
          {d.type === "toggle" ? <Toggle checked={!!v[d.key]} onChange={(x) => setV({ ...v, [d.key]: x })} testid={`module-setting-${d.key}`} />
            : <Input type={d.type === "password" ? "password" : d.type === "number" ? "number" : "text"} value={v[d.key] ?? ""} data-testid={`module-setting-${d.key}`}
                placeholder={d.type === "password" && m.secrets_set?.includes(d.key) ? "Saved (hidden) · leave empty to keep it" : undefined}
                onChange={(e) => setV({ ...v, [d.key]: d.type === "number" ? (e.target.value === "" ? null : Number(e.target.value)) : e.target.value })} />}
        </Field>
      ))}
    </Modal>
  );
}

function LogsModal({ m, onClose }) {
  const [lines, setLines] = useState([]);
  useEffect(() => {
    if (!m) return undefined;
    const load = () => api(`/admin/modules/${m.id}/logs`).then((d) => setLines(d.lines || [])).catch(() => {});
    load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, [m]);
  return (
    <Modal open={!!m} onClose={onClose} wide title={`Program log · ${m?.name || ""}`} testid="module-logs-modal">
      <pre className="max-h-[60vh] overflow-auto text-[11px] font-mono text-slate-300 whitespace-pre-wrap" data-testid="module-logs">{lines.length ? lines.join("\n") : "Nothing yet."}</pre>
    </Modal>
  );
}

function ModuleRow({ m, act, full }) {
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-3 border-b border-white/5" data-testid={`module-row-${m.id}`}>
      <Puzzle className="w-5 h-5 text-orange-300 shrink-0" />
      <div className="min-w-0 flex-1 basis-[calc(100%-2.5rem)] sm:basis-0">
        <div className="text-sm text-slate-100 font-medium flex flex-wrap items-center gap-x-2 gap-y-1">{m.name} <span className="font-mono text-[11px] text-slate-500" data-testid={`module-version-${m.id}`}>v{m.version}</span>
          <Creator name={m.author} url={m.author_url} testid={`module-author-${m.id}`} />
          <ScanBadge m={m} onOpen={act.report} />
          <LibsBadge m={m} onOpen={act.libs} />
          {m.update_available && <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300" data-testid={`module-update-available-${m.id}`}>v{m.latest} available</span>}</div>
        <div className="text-[11px] text-slate-500 truncate">{m.description || "—"} · {m.source === "github" ? <a href={ghUrl(m.repo)} target="_blank" rel="noreferrer">{m.repo}</a> : ".zip"} · {fmt.dateTime(m.updated_at)}</div>
      </div>
      <span className="text-[11px] font-mono text-slate-400 max-w-[260px] truncate" title={m.status} data-testid={`module-status-${m.id}`}>{m.status || (m.enabled ? "—" : "disabled")}</span>
      <Status value={m.enabled ? "enabled" : "disabled"} />
      {full && <>
      <Toggle checked={m.enabled} onChange={(v) => act.enable(m, v)} testid={`module-enable-${m.id}`} />
      {m.source === "github" && <IconBtn icon={ArrowUpCircle} title="Atualizar do GitHub (verificado antes de novo)" onClick={() => act.update(m)} data-testid={`module-update-${m.id}`} />}
      {m.rollback && <IconBtn icon={History} title={`Go back to before ${m.rollback.from ? `the update to v${m.rollback.to}` : "its install"} (${fmt.dateTime(m.rollback.at)})`} onClick={() => act.rollback(m)} data-testid={`module-rollback-${m.id}`} />}
      <IconBtn icon={Settings2} title="Configurações" onClick={() => act.settings(m)} data-testid={`module-settings-${m.id}`} />
      <IconBtn icon={ScrollText} title="Registro do programa" onClick={() => act.logs(m)} data-testid={`module-logs-${m.id}`} />
      <IconBtn icon={Trash2} tone="danger" title="Desinstalar" onClick={() => act.remove(m)} data-testid={`module-uninstall-${m.id}`} />
      </>}
    </div>
  );
}

// turning a module on starts its program: the admin's password again
function EnableModal({ m, onClose, onDone }) {
  const toast = useToast();
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { setPw(""); setBusy(false); }, [m]);
  if (!m) return null;
  const go = async () => {
    setBusy(true);
    try { await api(`/admin/modules/${m.id}/enable`, { method: "POST", body: { enabled: true, password: pw } }); toast(`${m.name} enabled`); onDone(); onClose(); }
    catch (e) { toast(e.message, "err"); } finally { setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={`Turn on ${m.name}`} testid="module-enable-modal"
      footer={<><Button onClick={onClose} data-testid="module-enable-cancel">Cancelar</Button><Button variant="primary" loading={busy} disabled={!pw} onClick={go} data-testid="module-enable-confirm">Ativar</Button></>}>
      <p className="text-xs text-slate-400 mb-3">O programa dele inicia no servidor principal, com acesso total ao banco.</p>
      <Unlock pw={pw} setPw={setPw} />
    </Modal>
  );
}

export default function Modules() {
  const toast = useToast();
  const { user } = useAuth();
  const full = can(user, "*");
  const [en, setEn] = useState(null);
  const [rows, setRows] = useState(null);
  const [inst, setInst] = useState(false);
  const [set, setSet] = useState(null);
  const [lg, setLg] = useState(null);
  const [del, setDel] = useState(null);
  const [keep, setKeep] = useState(false);
  const [rv, setRv] = useState(null);
  const [rep, setRep] = useState(null);
  const [back, setBack] = useState(null);
  const [libs, setLibs] = useState(null);
  const add = useUrlAction("new");
  useEffect(() => { if (add && full) setInst(true); }, [add, full]);
  const load = useCallback(() => api("/admin/modules").then((d) => setRows(d.rows)).catch((e) => toast(e.message, "err")), [toast]);
  useEffect(() => { load(); }, [load]);
  const run = (p, msg) => p.then(() => { if (msg) toast(msg); load(); window.dispatchEvent(new Event("np-modules")); }).catch((e) => toast(e.message, "err"));
  const act = {
    enable: (m, v) => (v ? setEn(m) : run(api(`/admin/modules/${m.id}/enable`, { method: "POST", body: { enabled: false } }), `${m.name} disabled`)),
    update: (m) => api(`/admin/modules/${m.id}/update`, { method: "POST" }).then(setRv).catch((e) => toast(e.message, "err")),
    settings: setSet, logs: setLg, remove: (m) => { setKeep(false); setDel(m); }, report: setRep, rollback: setBack, libs: setLibs,
  };
  const refresh = () => { load(); window.dispatchEvent(new Event("np-modules")); };
  return (
    <div data-testid="modules-page">
      <PageHead title="Módulos" sub="Como no XC VM: adiciona funções ao painel. Um módulo pode criar tabelas próprias, adicionar páginas ao menu e rodar o próprio programa."
>
        {full && <>
        <Button icon={RefreshCw} onClick={() => run(api("/admin/modules/check", { method: "POST" }), "Updates checked")} data-testid="modules-check-btn">Verificar atualizações</Button>
        <Button variant="primary" icon={Upload} onClick={() => setInst(true)} data-testid="modules-install-btn">Instalar um módulo</Button>
        </>}
      </PageHead>
      <Card className="p-0 mt-3 sm:mt-0">
        {!rows ? <p className="p-6 text-xs text-slate-500">Carregando…</p> : rows.length === 0
          ? <p className="p-6 text-xs text-slate-500" data-testid="modules-empty">Nenhum módulo ainda. Instale um de um .zip ou repositório do GitHub.</p>
          : rows.map((m) => <ModuleRow key={m.id} m={m} act={act} full={full} />)}
      </Card>
      <ModuleMarket rows={rows} full={full} onReview={setRv} />
      {full ? <ExampleCard rows={rows} onReview={setRv} />
        : <p className="mt-3 text-[11px] text-slate-500" data-testid="modules-full-admin-only">Só um administrador total pode instalar, atualizar, ativar ou remover módulos.</p>}
      <p className="mt-3 text-[11px] text-slate-500" data-testid="modules-safe-mode-hint">
        A module changed the panel's menu or pages and you want the panel as before: turn the module off (the panel's own menu is back at once).
        If you cannot reach this page, open <a href={`${window.NP_CODE ? `/${window.NP_CODE}` : ""}/modules?np_safe=1`} className="text-orange-300 hover:underline font-mono" data-testid="modules-safe-mode-link">/modules?np_safe=1</a>: the panel opens without the modules' scripts.
      </p>
      <EnableModal m={en} onClose={() => setEn(null)} onDone={refresh} />
      <InstallModal open={inst} onClose={() => setInst(false)} onReview={setRv} />
      <ReviewModal rv={rv} onClose={() => setRv(null)} onDone={refresh} />
      <ReportModal m={rep} onClose={() => setRep(null)} />
      <RollbackModal m={back} onClose={() => setBack(null)} onDone={refresh} />
      <LibrariesModal m={libs} full={full} onClose={() => setLibs(null)} onDone={refresh} />
      <SettingsModal m={set} onClose={() => setSet(null)} onSaved={load} />
      <LogsModal m={lg} onClose={() => setLg(null)} />
      <Modal open={!!del} onClose={() => setDel(null)} title={`Uninstall ${del?.name || ""}?`} testid="module-uninstall-modal"
        footer={<><Button onClick={() => setDel(null)}>Cancelar</Button><Button variant="danger" data-testid="module-uninstall-confirm"
          onClick={() => { const m = del; setDel(null); run(api(`/admin/modules/${m.id}`, { method: "DELETE", query: keep ? { keep_data: 1 } : {} }), `${m.name} uninstalled`); }}>Desinstalar</Button></>}>
        <p className="text-xs text-slate-400 mb-3">O programa dele para, os arquivos e páginas são removidos. Sem a caixa abaixo, o uninstall.sql dele também remove as tabelas.</p>
        <Toggle checked={keep} onChange={setKeep} label="Manter os dados dele (tabelas)" testid="module-keep-data" />
      </Modal>
    </div>
  );
}

// Go back: the database copy made before the last install / update, and the previous files
function RollbackModal({ m, onClose, onDone }) {
  const toast = useToast();
  const [job, setJob] = useState(null);
  const [busy, setBusy] = useState(false);
  const [pw, setPw] = useState("");
  useEffect(() => { setJob(null); setBusy(false); setPw(""); }, [m]);
  const st = useJob(job, (s) => { setBusy(false); if (s.error) toast(s.error, "err"); else { toast(`${m.name}: back to before ${m.rollback.from ? `v${m.rollback.to}` : "its install"}`); onDone(); onClose(); } });
  if (!m?.rollback) return null;
  const r = m.rollback;
  const go = async () => { setBusy(true); try { setJob((await api(`/admin/modules/${m.id}/rollback`, { method: "POST", body: { password: pw } })).job); } catch (e) { setBusy(false); toast(e.message, "err"); } };
  return (
    <Modal open onClose={job && !st?.done ? () => {} : onClose} title={`Go back · ${m.name}`} testid="module-rollback-modal"
      footer={<><JobStatus st={st} /><span className="flex-1" /><Button onClick={onClose} disabled={!!job && !st?.done} data-testid="module-rollback-cancel">Cancelar</Button>
        <Button variant="danger" loading={busy} disabled={!!job || !pw} onClick={go} data-testid="module-rollback-confirm">Voltar</Button></>}>
      <p className="text-xs text-slate-300">{r.from ? `Back to v${r.from}, as it was before the update to v${r.to}` : "Back to before this module was installed"}.</p>
      <div className="p-3 rounded-md border border-rose-500/40 bg-rose-500/10 text-[12px] text-rose-200" data-testid="module-rollback-warning">
        The whole database goes back to the copy made on {fmt.dateTime(r.at)}: everything changed since then (lines, credits, channels, settings, other modules) is lost. {r.from ? "The previous files of the module come back." : "The module and its tables are removed."}</div>
      <div className="font-mono text-[11px] text-slate-500" data-testid="module-rollback-backup">{r.backup}</div>
      <Unlock pw={pw} setPw={setPw} />
    </Modal>
  );
}

// /m/ID/page: the module's page inside the panel; its files need the ticket the panel gives a logged-in admin
export function ModuleFrame({ area = "admin" }) {
  const { id, "*": rest } = useParams();
  return <ModuleView key={`${id}/${rest}`} id={id} path={`/${rest || ""}`} area={area} testid="module-frame"
    className="w-full h-[calc(100vh-7rem)] rounded-lg border border-white/10 bg-[#0b0f17]" />;
}
