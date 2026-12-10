import { useState } from "react";
import { Bot, Plus, Search, Send, Trash2, CircleCheck, CircleAlert } from "lucide-react";
import { api } from "../../api";
import { Button, Card, Field, IconBtn, Input, useToast } from "../../ui";
import { CardHead } from "./bits";

// bot token + the chats that receive the alerts (found from the bot's recent messages, or typed)
export function BotCard({ cfg, token, setToken, chats, setChats }) {
  const toast = useToast();
  const [found, setFound] = useState(null);
  const [busy, setBusy] = useState("");
  const [manual, setManual] = useState("");
  const [results, setResults] = useState(null);
  const run = (what, path, then) => {
    setBusy(what);
    api(path, { method: "POST", body: { token, chats } }).then(then).catch((e) => toast(e.message, "err")).finally(() => setBusy(""));
  };
  const add = (c) => !chats.some((x) => x.id === c.id) && setChats([...chats, { id: c.id, name: c.name || "" }]);
  const addManual = () => { const id = manual.trim(); if (id) { add({ id, name: "" }); setManual(""); } };
  return (
    <Card data-testid="tg-bot-card">
      <CardHead icon={Bot} title="Conexão do bot" sub="O bot envia os alertas aos seus chats ou grupos do Telegram">
        {cfg.bot ? <span className="text-[11px] font-mono text-emerald-300" data-testid="tg-bot-name">@{cfg.bot.username}</span>
          : <span className="text-[11px] text-slate-500" data-testid="tg-bot-name">Nenhum bot conectado</span>}
      </CardHead>
      <div className="p-5 space-y-5">
        <Steps />
        <Field label="Token do bot" hint={cfg.token_set ? `Saved (ends with ${cfg.token_hint}). Paste a new token only to replace it.` : "From @BotFather, it looks like 123456789:AAH…"}>
          <Input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} data-testid="tg-token-input"
            placeholder={cfg.token_set ? "•••••••••• saved" : "123456789:AAH..."} />
        </Field>
        <ChatList chats={chats} setChats={setChats} results={results} />
        <div className="flex flex-wrap gap-2">
          <Input value={manual} onChange={(e) => setManual(e.target.value)} onKeyDown={(e) => e.key === "Enter" && addManual()}
            placeholder="ID do chat (ex.: 123456789 ou -100…)" className="flex-1 min-w-[180px]" data-testid="tg-chat-manual-input" />
          <Button icon={Plus} onClick={addManual} data-testid="tg-chat-add-btn">Adicionar</Button>
          <Button icon={Search} loading={busy === "detect"} onClick={() => run("detect", "/admin/telegram/detect", (r) => setFound(r.chats))} data-testid="tg-detect-btn">Encontrar meus chats</Button>
          <Button variant="primary" icon={Send} loading={busy === "test"} disabled={!chats.length}
            onClick={() => run("test", "/admin/telegram/test", (r) => { setResults(r.results); toast(r.results.every((x) => x.ok) ? "Test message sent" : "Some chats could not be reached", r.results.every((x) => x.ok) ? "ok" : "err"); })}
            data-testid="tg-test-btn">Enviar uma mensagem de teste</Button>
        </div>
        {found && <Found found={found} chats={chats} add={add} />}
      </div>
    </Card>
  );
}

function Steps() {
  const s = ["In Telegram, open @BotFather, send /newbot and copy the token it gives you.",
    "Send any message to your new bot (or add it to your group).", "Click Encontrar meus chats, add yours, then Send a test message and Save."];
  return (
    <ol className="grid sm:grid-cols-3 gap-2" data-testid="tg-steps">
      {s.map((t, i) => (
        <li key={i} className="flex gap-2 rounded-md border border-white/5 bg-white/[0.02] p-2.5 text-[11px] text-slate-400 leading-relaxed">
          <span className="shrink-0 w-5 h-5 rounded-full bg-orange-600/20 text-orange-300 font-mono text-[10px] flex items-center justify-center">{i + 1}</span>{t}
        </li>
      ))}
    </ol>
  );
}

function ChatList({ chats, setChats, results }) {
  if (!chats.length) return <p className="text-[11px] text-amber-300/90" data-testid="tg-chats-empty">Nenhum chat ainda: os alertas precisam de pelo menos um chat.</p>;
  return (
    <div className="rounded-md border border-white/10 divide-y divide-white/5" data-testid="tg-chat-list">
      {chats.map((c) => {
        const r = results?.find((x) => x.id === c.id);
        return (
          <div key={c.id} className="flex items-center gap-3 px-3 py-2 text-xs" data-testid={`tg-chat-${c.id}`}>
            <span className="flex-1 min-w-0 truncate text-slate-200">{c.name || "Chat"}<span className="ml-2 font-mono text-[11px] text-slate-500">{c.id}</span></span>
            {r && (r.ok ? <span className="inline-flex items-center gap-1 text-[11px] text-emerald-300"><CircleCheck className="w-3.5 h-3.5" />received</span>
              : <span className="inline-flex items-center gap-1 text-[11px] text-rose-300 truncate max-w-[220px]" title={r.error}><CircleAlert className="w-3.5 h-3.5 shrink-0" />{r.error}</span>)}
            <IconBtn icon={Trash2} tone="danger" title="Remover" onClick={() => setChats(chats.filter((x) => x.id !== c.id))} data-testid={`tg-chat-remove-${c.id}`} />
          </div>
        );
      })}
    </div>
  );
}

function Found({ found, chats, add }) {
  if (!found.length) return <p className="text-[11px] text-slate-500" data-testid="tg-found-empty">Nenhum chat encontrado: mande uma mensagem ao seu bot (ou adicione-o ao seu grupo) e clique Encontrar meus chats de novo.</p>;
  return (
    <div className="rounded-md border border-orange-500/20 bg-orange-500/5 p-3 space-y-2" data-testid="tg-found-list">
      <p className="text-[11px] text-orange-200">Chats que escreveram ao bot recentemente:</p>
      {found.map((c) => (
        <div key={c.id} className="flex items-center gap-2 text-xs">
          <span className="flex-1 truncate text-slate-200">{c.name || c.id}<span className="ml-2 text-[11px] text-slate-500">{c.type} · {c.id}</span></span>
          <Button className="h-7" icon={Plus} disabled={chats.some((x) => x.id === c.id)} onClick={() => add(c)} data-testid={`tg-found-add-${c.id}`}>
            {chats.some((x) => x.id === c.id) ? "Added" : "Add"}
          </Button>
        </div>
      ))}
    </div>
  );
}
