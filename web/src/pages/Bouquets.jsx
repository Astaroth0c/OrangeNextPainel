import { Copy, RefreshCw } from "lucide-react";
import { api } from "../api";
import ResourcePage from "../Resource";
import { IconBtn } from "../ui";
import { BQ_CATS, BQ_IDS, BouquetContent } from "./BouquetEditor";

const EMPTY = { live_ids: [], movie_ids: [], series_ids: [], live_cats: [], movie_cats: [], series_cats: [] };

const count = (r, k, n) => (
  <span className="inline-flex items-center gap-1 font-mono text-orange-300" data-testid={`bouquet-${k}-count-${r.id}`}>
    {r[n]}{(r[BQ_CATS[k]] || []).length > 0 && <RefreshCw className="w-3 h-3 text-emerald-400" title="O conteúdo novo das categorias seguidas entra automaticamente" />}
  </span>
);

async function duplicate(r, ctx) {
  try {
    const b = await api(`/admin/bouquets/${r.id}`);
    const body = { name: `${b.name} (copy)` };
    [...Object.values(BQ_IDS), ...Object.values(BQ_CATS)].forEach((k) => { body[k] = b[k] || []; });
    await api("/admin/bouquets", { method: "POST", body });
    ctx.toast(`"${body.name}" created`);
    ctx.reload();
  } catch (e) { ctx.toast(e.message, "err"); }
}

export default function Bouquets() {
  return (
    <ResourcePage testid="bouquets-page" title="Bouquets" sub="Grupos de canais, filmes e séries entregues às linhas pelos pacotes" endpoint="/admin/bouquets"
      createLabel="Add bouquet" modalWide modalFull bulk={["delete"]} defaults={EMPTY} toForm={(r) => ({ ...EMPTY, ...r })}
      rowActions={(r, ctx) => <IconBtn icon={Copy} title="Duplicar" onClick={() => duplicate(r, ctx)} data-testid={`bouquet-duplicate-${r.id}`} />}
      fields={[
        { key: "name", label: "Nome", required: true, full: true },
        { key: "content", label: "Conteúdo", type: "custom", full: true, render: (v, set) => <BouquetContent value={v} set={set} /> },
      ]}
      columns={[
        { key: "name", label: "Nome", sort: true, render: (r) => <span className="font-medium">{r.name}</span> },
        { key: "live_count", label: "Live", render: (r) => count(r, "live", "live_count") },
        { key: "movie_count", label: "Filmes", render: (r) => count(r, "movie", "movie_count") },
        { key: "series_count", label: "Séries", render: (r) => count(r, "series", "series_count") },
      ]}
    />
  );
}
