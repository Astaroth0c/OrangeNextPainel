import { useEffect, useRef, useState } from "react";
import { Zap, ChevronDown, Radio, Film, Users, Tv2, ScrollText, Wrench, ListChecks, Shield, Megaphone, BellRing } from "lucide-react";
import { NavLink } from "react-router-dom";
import { api } from "./api";
import { Button, Modal, cx, useToast } from "./ui";

// XUI quick tools that apply to NexPanel: [key, label, what it does, destructive]
export const QUICK_TOOLS = [
  ["Canais", Radio, [
    ["restart_all_streams", "Reiniciar todos os canais", "Todos os canais em execução reiniciam em todos os servidores (o espectador vê uma breve interrupção)."],
    ["restart_online_streams", "Reiniciar canais online", "Somente os canais que estão sendo assistidos agora reiniciam."],
    ["restart_down_streams", "Reiniciar canais fora do ar", "Os canais fora do ar ou reconectando tentam as fontes de novo na hora. As cópias saudáveis em outros servidores não são tocadas."],
    ["restart_missing_codecs", "Reiniciar canais sem codecs", "Canais online sem faixa de vídeo ou áudio detectada reiniciam."],
    ["start_offline_streams", "Iniciar todos os canais parados", "Todo canal parado ou desativado volta a rodar (canais sob demanda começam com o primeiro espectador)."],
    ["stop_online_streams", "Parar canais online", "Todo canal que está sendo assistido agora é parado: os sob demanda voltam ao modo ocioso (o próximo espectador os reinicia), os 24/7 ficam parados até Iniciar.", true],
    ["stop_down_streams", "Parar canais fora do ar", "Todo canal que está fora do ar é parado: os sob demanda voltam ao modo ocioso (o próximo espectador os reinicia), os 24/7 ficam parados até Iniciar.", true],
  ]],
  ["Filmes & séries", Film, [
    ["delete_duplicate_vod", "Apagar filmes e episódios duplicados", "Filmes (e episódios de uma série) com exatamente a mesma fonte: a cópia mais antiga é mantida.", true],
    ["replace_movie_years", "Tirar os anos dos nomes dos filmes", "\"Dune (2021)\" vira \"Dune\", com o ano 2021."],
    ["replace_series_years", "Tirar os anos dos nomes das séries", "\"Dark (2017)\" vira \"Dark\", com o ano 2017."],
    ["tmdb_add_movies", "Preencher TMDB dos filmes", "Filmes sem info do TMDB são buscados por nome e ano: pôster, sinopse, nota, gênero (só campos vazios são preenchidos)."],
    ["tmdb_refresh_movies", "Atualizar TMDB dos filmes", "Filmes vinculados ao TMDB recebem de novo pôster, sinopse, nota e gênero."],
    ["tmdb_add_series", "Preencher TMDB das séries", "Séries sem info do TMDB são buscadas por nome (só campos vazios são preenchidos)."],
    ["tmdb_refresh_series", "Atualizar TMDB das séries", "Séries vinculadas ao TMDB recebem de novo pôster, sinopse, nota e gênero."],
    ["rescan_watch_folders", "Escanear todas as pastas agora", "Arquivos novos são adicionados sem esperar a próxima varredura."],
  ]],
  ["Linhas", Users, [
    ["remove_expired_lines", "Apagar linhas vencidas", "Linhas cuja data de vencimento já passou (MAG / Enigma2 estão nas ferramentas próprias).", true],
    ["remove_trial_lines", "Apagar linhas de teste", "Todas as linhas de teste.", true],
    ["remove_expired_trial_lines", "Apagar testes vencidos", "Linhas de teste cuja data de vencimento já passou.", true],
    ["block_trial_lines", "Desativar linhas de teste", "Todas as linhas de teste são desativadas e desconectadas."],
    ["unblock_trial_lines", "Ativar linhas de teste", "Toda linha de teste desativada volta a funcionar."],
    ["flush_ip_locks", "Remover todos os bloqueios de IP", "Linhas travadas em um endereço IP passam a funcionar de qualquer IP."],
    ["flush_ua_locks", "Remover todos os bloqueios de app", "Linhas travadas em um app (user agent) passam a funcionar em qualquer app."],
    ["flush_country_locks", "Remover todos os bloqueios de país", "Linhas travadas em um país (país forçado) passam a funcionar de qualquer país permitido. Com \"País pela primeira conexão\" ligado, a próxima conexão trava de novo."],
    ["kill_all_connections", "Desconectar todo mundo", "Todas as conexões ativas são fechadas; os players reconectam sozinhos.", true],
  ]],
  ["MAG & Enigma2", Tv2, [
    ["remove_expired_devices", "Apagar aparelhos vencidos", "Aparelhos MAG e Enigma2 cuja linha venceu.", true],
    ["remove_trial_devices", "Apagar aparelhos de teste", "Aparelhos MAG e Enigma2 em linha de teste.", true],
    ["flush_device_locks", "Remover travas de aparelho", "Aparelhos travados ao MAC / serial podem entrar por outro box."],
  ]],
  ["Anti-bloqueio de regiões", Shield, [
    ["anti_block_on", "Ligar todas as regiões de anti-bloqueio", "Espectadores de seus países passam pelos proxies (dia de jogo). Cada região também tem o próprio interruptor em Proxies > Anti-bloqueio de regiões. Quem já está assistindo não é cortado."],
    ["anti_block_off", "Desligar todas as regiões de anti-bloqueio", "Espectadores voltam direto aos servidores; linhas com Forçar proxy continuam pelo proxy. Quem já está assistindo não é cortado."],
  ]],
  ["Logs", ScrollText, [
    ["clear_activity_logs", "Limpar logs de atividade", "Todos os registros de Logs > Atividade.", true],
    ["clear_stream_logs", "Limpar logs de streams", "Todos os registros de Logs > Streams.", true],
    ["clear_connection_history", "Limpar histórico de conexões", "Todas as conexões encerradas de Logs > Histórico de conexões.", true],
    ["clear_watch_logs", "Limpar logs das pastas", "Todos os registros do log das pastas monitoradas.", true],
    ["clear_resale_alerts", "Limpar alertas de revenda", "Todos os alertas de revenda, abertos ou tratados.", true],
    ["clear_login_flood", "Desbloquear IPs bloqueados por flood", "IPs bloqueados após logins errados ou excesso de pedidos voltam a conectar."],
  ]],
  ["Geral", Wrench, [
    ["flush_blocked_ips", "Remover todos os IPs bloqueados", "Esvazia a lista de IPs dos Bloqueios.", true],
    ["flush_blocked_uas", "Remover todos os user agents bloqueados", "Esvazia a lista de user agents dos Bloqueios.", true],
    ["flush_blocked_asns", "Remover todos os ASN / ISPs bloqueados", "Esvazia a lista de ASN dos Bloqueios.", true],
    ["flush_blocked_countries", "Remover todos os países bloqueados", "Esvazia a lista de países dos Bloqueios.", true],
    ["force_epg_update", "Atualizar a grade agora", "Toda fonte de grade (EPG) é baixada de novo."],
    ["clear_cache", "Limpar o cache do catálogo", "Playlists, grade e listas são reconstruídas."],
    ["push_settings", "Enviar configurações aos servidores", "Todo servidor de streaming recarrega as configurações."],
    ["cleanup_database", "Limpar o banco de dados", "Remove conteúdo apagado dos bouquets, servidores removidos dos canais e bouquets removidos das linhas e pacotes."],
  ]],
];

function RunTool({ tool, onClose }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  useEffect(() => { setDone(null); }, [tool]);
  if (!tool) return null;
  const [key, label, desc, danger] = tool;
  const run = async () => {
    setBusy(true);
    try { const r = await api(`/admin/quick_tools/${key}`, { method: "POST", body: {} }); setDone(r.message); toast(r.message); }
    catch (e) { toast(e.message, "err"); }
    setBusy(false);
  };
  return (
    <Modal open onClose={onClose} title={label} testid="quick-tool-dialog"
      footer={done ? <Button onClick={onClose} data-testid="quick-tool-close-btn">Fechar</Button>
        : <><Button onClick={onClose} data-testid="quick-tool-cancel-btn">Cancelar</Button>
          <Button variant={danger ? "danger" : "primary"} loading={busy} onClick={run} icon={Zap} data-testid="quick-tool-run-btn">Executar em todos os servidores</Button></>}>
      <p className="text-sm text-slate-300" data-testid="quick-tool-desc">{desc}</p>
      {danger && !done && <p className="mt-3 text-[11px] text-rose-300" data-testid="quick-tool-warning">Isto não pode ser desfeito.</p>}
      {done && <p className="mt-3 text-xs font-mono text-emerald-300" data-testid="quick-tool-result">{done}</p>}
    </Modal>
  );
}

export function QuickToolsMenu() {
  const [open, setOpen] = useState(false);
  const [tool, setTool] = useState(null);
  const box = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    const esc = (e) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  return (
    <div className="relative" ref={box}>
      <button onClick={() => setOpen(!open)} data-testid="topbar-quick-tools-btn" aria-expanded={open}
        className={cx("inline-flex items-center gap-1.5 h-8 px-3 rounded-md text-xs font-medium border transition-colors",
          open ? "bg-amber-500/15 border-amber-400/40 text-amber-200" : "border-white/10 text-slate-300 hover:text-amber-200 hover:border-amber-400/30")}>
        <Zap className="w-3.5 h-3.5" />Ferramentas Rápidas<ChevronDown className={cx("w-3 h-3 transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className="rise fixed left-2 right-2 top-14 sm:absolute sm:left-0 sm:right-auto sm:top-10 z-50 sm:w-[min(980px,calc(100vw-2rem))] max-h-[75vh] overflow-y-auto rounded-lg border border-white/10 bg-side/95 backdrop-blur-xl shadow-2xl p-4"
          data-testid="quick-tools-menu">
          <div className="flex items-center justify-between mb-3">
            <span className="text-[11px] font-mono text-slate-400">Cada ferramenta roda em todos os servidores, após uma confirmação</span>
          </div>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {QUICK_TOOLS.map(([g, Icon, items]) => (
              <div key={g} data-testid={`quick-tools-group-${g.toLowerCase().replace(/[^a-z]+/g, "-")}`}>
                <div className="flex items-center gap-1.5 px-2 mb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-slate-500"><Icon className="w-3.5 h-3.5" />{g}</div>
                {items.map((t) => (
                  <button key={t[0]} onClick={() => { setTool(t); setOpen(false); }} data-testid={`qt-${t[0]}`} title={t[2]}
                    className={cx("w-full text-left px-2 py-1.5 rounded text-xs transition-colors hover:bg-white/5", t[3] ? "text-slate-300 hover:text-rose-200" : "text-slate-300 hover:text-amber-100")}>
                    {t[1]}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
      <RunTool tool={tool} onClose={() => setTool(null)} />
    </div>
  );
}

export function MassEditLink() {
  return (
    <NavLink to="/mass-edit" data-testid="topbar-mass-edit-link"
      className={({ isActive }) => cx("inline-flex items-center gap-1.5 h-8 px-3 rounded-md text-xs font-medium border transition-colors",
        isActive ? "bg-orange-600/15 border-orange-500/40 text-orange-200" : "border-white/10 text-slate-300 hover:text-orange-200 hover:border-orange-400/30")}>
      <ListChecks className="w-3.5 h-3.5" />Mass Edit
    </NavLink>
  );
}

// Announcement cards (np_cards / engine card.go)
export function CardsLink() {
  return (
    <NavLink to="/cards" data-testid="topbar-cards-link" title="Cartões de Aviso"
      className={({ isActive }) => cx("inline-flex items-center gap-1.5 h-8 px-3 rounded-md text-xs font-medium border transition-colors",
        isActive ? "bg-orange-600/15 border-orange-500/40 text-orange-200" : "border-white/10 text-slate-300 hover:text-orange-200 hover:border-orange-400/30")}>
      <Megaphone className="w-3.5 h-3.5" /><span className="hidden sm:inline">Cartões</span>
      <span className="hidden sm:inline text-[9px] font-mono font-semibold uppercase tracking-wider text-amber-300" data-testid="topbar-cards-beta">Beta</span>
    </NavLink>
  );
}

// the resellers' renewal cards waiting for the admin's approval (np_rcards)
export function RenewalApprovals() {
  const [n, setN] = useState(0);
  useEffect(() => {
    const load = () => api("/admin/cards/renewal/options").then((o) => setN(o.pending || 0)).catch(() => {});
    load();
    const t = setInterval(load, 60000);
    window.addEventListener("np-renewal", load);
    return () => { clearInterval(t); window.removeEventListener("np-renewal", load); };
  }, []);
  if (!n) return null;
  return (
    <NavLink to="/cards?tab=renewal" data-testid="topbar-renewal-approvals" title="Cartões de renovação de revendedores esperando sua aprovação"
      className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md text-xs font-medium border border-amber-500/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20 transition-colors">
      <BellRing className="w-3.5 h-3.5" /><span data-testid="topbar-renewal-approvals-count">{n}</span><span className="hidden sm:inline">card{n === 1 ? "" : "s"} to approve</span>
    </NavLink>
  );
}
