import { useState } from "react";
import { Shuffle } from "lucide-react";
import { api } from "../api";
import { Button, Confirm, Input, Toggle, useToast } from "../ui";

// access codes and API addresses: a random code, its input, and its on / off switch in the lists
export const genCode = () => Array.from(crypto.getRandomValues(new Uint8Array(10)), (b) => "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"[b % 54]).join("");

export function CodeInput({ v, set }) {
  return (
    <div className="flex gap-2">
      <Input data-testid="field-code" value={v.code || ""} onChange={(e) => set("code", e.target.value.replace(/[^A-Za-z0-9]/g, ""))} placeholder="4 to 32 letters or digits" />
      <Button icon={Shuffle} onClick={() => set("code", genCode())} data-testid="generate-code-btn">Generate</Button>
    </div>
  );
}

// turn a code off (kept, turned on again later) or on, from the list
export function CodeSwitch({ r, done, endpoint = "/admin/access_codes", what = "Its address stops opening the panel and the sessions opened through it end." }) {
  const toast = useToast();
  const [ask, setAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const flip = async () => {
    setBusy(true);
    try {
      const { code, kind, group_ids, whitelist, notes } = r;
      await api(`${endpoint}/${r.id}`, { method: "PUT", body: { code, kind, group_ids, whitelist, notes, enabled: !r.enabled } });
      toast(r.enabled ? "Code turned off (kept)" : "Code turned on"); done();
    } catch (e) { toast(e.message, "err"); }
    setBusy(false); setAsk(false);
  };
  return (
    <span onClick={(e) => e.stopPropagation()}>
      <Toggle checked={r.enabled} onChange={() => (r.enabled ? setAsk(true) : flip())} label={r.enabled ? "On" : "Off"} testid={`access-toggle-${r.id}`} />
      <Confirm open={ask} danger busy={busy} title="Turn this code off?" onCancel={() => setAsk(false)} onConfirm={flip}
        message={`${what} The code is kept: turn it on again at any time.`} />
    </span>
  );
}
