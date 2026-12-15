import { useState } from "react";
import { Lock, User, Smartphone, ArrowRight } from "lucide-react";
import { api, auth } from "../api";
import { useAuth } from "../App";
import { Button, Input } from "../ui";

export default function Login() {
  const { setUser, info } = useAuth();
  const [f, setF] = useState({ username: "", password: "", totp: "" });
  const [err, setErr] = useState("");
  const [needTotp, setNeedTotp] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErr("");
    try {
      const r = await api("/auth/login", { method: "POST", body: { ...f, access_code: window.NP_CODE || undefined } });
      auth.set(r.token);
      setUser(r.user);
    } catch (x) {
      if (x.data?.totp) setNeedTotp(true);
      setErr(x.message);
    }
    setBusy(false);
  };

  return (
    <div className="min-h-full grid lg:grid-cols-[1.1fr_1fr]">
      <div className="hidden lg:flex relative overflow-hidden border-r border-white/10 bg-side flex-col justify-between p-12">
        <div className="absolute inset-0 opacity-[0.07]" style={{ backgroundImage: "linear-gradient(#94a3b8 1px, transparent 1px), linear-gradient(90deg, #94a3b8 1px, transparent 1px)", backgroundSize: "36px 36px" }} />
        <div className="absolute -left-24 top-1/3 w-[520px] h-[520px] rounded-full bg-orange-600/10 blur-3xl" />
        <div className="relative flex items-center gap-2.5"><img src="/favicon.svg" alt="" className="w-8 h-8" /><span className="font-mono font-bold text-slate-100">{info.service_name || "OrangeNextPainel"}</span></div>
        <div className="relative space-y-5 max-w-md">
          <h1 className="font-mono text-4xl xl:text-5xl font-bold tracking-tight text-slate-50 leading-[1.05]">Central de<br />streaming.</h1>
          <p className="text-sm text-slate-400 leading-relaxed">Canais ao vivo, VOD, séries, linhas e revendedores — um só console. As streams iniciam no primeiro espectador e param quando o último sai.</p>
          <div className="grid grid-cols-3 gap-3 pt-4">
            {[["Sob demanda", "hubs ao vivo"], ["Xtream", "compatível"], ["Limites", "em tempo real"]].map(([a, b]) => (
              <div key={a} className="rounded-lg border border-white/10 bg-surface/60 p-3">
                <div className="font-mono text-xs font-semibold text-orange-300">{a}</div>
                <div className="text-[11px] text-slate-500">{b}</div>
              </div>
            ))}
          </div>
        </div>
        <div className="relative text-[11px] font-mono text-slate-600">Erlang/OTP · Go · PostgreSQL · Valkey · Powered by NexPanel</div>
      </div>
      <div className="flex flex-col items-center justify-center p-6">
        <form onSubmit={submit} className="rise w-full max-w-sm space-y-5" data-testid="login-form">
          <div className="lg:hidden flex items-center gap-2 mb-6"><img src="/favicon.svg" alt="" className="w-7 h-7" /><span className="font-mono font-bold">{info.service_name || "OrangeNextPainel"}</span></div>
          <div>
            <h2 className="font-mono text-2xl font-bold text-slate-100">Entrar</h2>
            <p className="text-xs text-slate-500 mt-1">Acesso de administrador e revendedor</p>
          </div>
          <div className="space-y-3">
            <div className="relative">
              <User className="w-4 h-4 absolute left-3 top-2.5 text-slate-500" />
              <Input data-testid="login-username-input" autoFocus autoComplete="username" placeholder="Usuário" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} className="pl-9 h-10 text-sm" />
            </div>
            <div className="relative">
              <Lock className="w-4 h-4 absolute left-3 top-2.5 text-slate-500" />
              <Input data-testid="login-password-input" type="password" autoComplete="current-password" placeholder="Senha" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} className="pl-9 h-10 text-sm" />
            </div>
            {needTotp && (
              <div className="relative">
                <Smartphone className="w-4 h-4 absolute left-3 top-2.5 text-slate-500" />
                <Input data-testid="login-totp-input" inputMode="numeric" maxLength={6} autoFocus placeholder="Código 2FA (6 dígitos)" value={f.totp} onChange={(e) => setF({ ...f, totp: e.target.value.replace(/\D/g, "") })} className="pl-9 h-10 text-sm" />
                <p className="text-[11px] text-slate-500 mt-1">Abra seu app autenticador e digite o código atual.</p>
              </div>
            )}
          </div>
          {err && <div data-testid="login-error" className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-md px-3 py-2">{err}</div>}
          <Button type="submit" variant="primary" loading={busy} className="w-full h-10 text-sm" data-testid="login-submit-btn">Entrar <ArrowRight className="w-4 h-4" /></Button>
        </form>
        <div className="mt-6 text-center text-[10px] font-mono text-slate-600" data-testid="login-version">OrangeNextPainel v{info.version || "…"} · Powered by <a href="https://github.com/Mightyjay396/nexpanel" target="_blank" rel="noreferrer" className="hover:text-slate-400 underline decoration-dotted">NexPanel</a></div>
      </div>
    </div>
  );
}
