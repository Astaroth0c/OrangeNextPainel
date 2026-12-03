import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";

// menu links like XC VM (?new=1, ?import=folder, ?order=1): read once, then removed from the address
export function useUrlAction(key) {
  const [sp, setSp] = useSearchParams();
  const v = sp.get(key);
  const [hit, setHit] = useState(null);
  useEffect(() => {
    if (v === null) return;
    setHit({ v });
    setSp((p) => { const n = new URLSearchParams(p); n.delete(key); return n; }, { replace: true });
  }, [v]); // eslint-disable-line react-hooks/exhaustive-deps
  return hit;
}

// tab kept in the address, so a menu link opens it
export function useUrlTab(key, keys, def) {
  const [sp, setSp] = useSearchParams();
  const v = keys.includes(sp.get(key)) ? sp.get(key) : def;
  const set = (k) => setSp((p) => { const n = new URLSearchParams(p); if (k === def) n.delete(key); else n.set(key, k); return n; }, { replace: true });
  return [v, set];
}
