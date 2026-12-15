# SPEC — OrangeNextPainel v1.3.0 "Pagamentos & Players"

Data: 2026-12-14 · Status: aprovado pelo usuário · Base: v1.2.0 (branch `fix/store-compile`)

## 0. Resumo

Quatro entregas na mesma release:

1. **Cobrança automática via Pix** — pedido da vitrine gera QR Pix; pagamento confirmado libera a linha
   automaticamente (com `pix_hold`) e notifica (Telegram).
2. **Pacotes de créditos para revenda** — o superior cria pacotes; o sub compra via Pix do superior e os
   créditos caem no ledger automaticamente.
3. **Player hospedado `/player`** — página pública com dois modos: **Minha lista** (linha deste servidor)
   e **Avulso** (Xtream de terceiros, via proxy no painel, exige licença paga).
4. **Mini player de teste** (`Preview.jsx`) — suporte a `.ts` ao vivo (mpegts.js), zap, info do stream.

Núcleo (`panel/core/`, `np_core.*`), AGPL-3.0 e a atribuição "Powered by NexPanel" permanecem intocados;
todas as páginas novas passam pelo `np_core:stamp/2`.

## 1. Cobrança Pix

### 1.1 Gateways (adaptadores plugáveis)
- Configuração **por dono** (admin, revendedor, sub-revendedor), isolada: settings com prefixo `pix_`
  (`pix_gateway` = `none` | `mercadopago` | `static`; `pix_mercadopago_token`; `pix_static_key`,
  `pix_static_name`, `pix_static_city`). Tokens/chaves entram em `?SECRET_SETTINGS` (nunca voltam
  mascarados sem a flag).
- **Mercado Pago** (v1.3.0): cria cobrança `POST /v1/payments` (`payment_method_id=pix`,
  `external_reference=<charge_id>`), devolve `point_of_interaction.transaction_data.qr_code`
  (copia-e-cola) e `qr_code_base64`. Confirmação: webhook `POST /api/pix/webhook/<token-do-dono>`
  (`{type:"payment", data:{id}}`) → `GET /v1/payments/<id>` com o token do dono → `status=approved`.
  Fallback: polling do próprio cargo a cada 10 s até expirar.
- **Estático** (v1.3.0): o painel gera um **BR Code EMV** válido (CRC16-CCITT) com a chave Pix do dono,
  valor e txid (26 chars). Não há webhook: o dono confirma manualmente (botão "Confirmar pagamento" na
  lista de pedidos/cobranças) ou o polling não se aplica.
- **Efí/GerenciaNet e outros**: ficam para v1.3.1+ — o módulo `np_pix` define a interface do adaptador
  (`create/4` → `{ok, Charge}`, `verify/2` → `{paid, Ref}` | `pending` | `error`); novos gateways não
  mudam nada além do adaptador.
- Módulo: `panel/src/np_pix.erl`. Loop de polling em `nexpanel_app` (10 s, `catch`, nunca derruba o painel).

### 1.2 Tabelas (db/schema.sql)
```sql
ALTER TABLE store_orders ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'created';
ALTER TABLE store_orders ADD COLUMN IF NOT EXISTS txid text NOT NULL DEFAULT '';
ALTER TABLE store_orders ADD COLUMN IF NOT EXISTS amount_cents bigint NOT NULL DEFAULT 0;
ALTER TABLE store_orders ADD COLUMN IF NOT EXISTS paid_at timestamptz;

CREATE TABLE IF NOT EXISTS store_plans (       -- preço de venda por plano da loja
  id bigserial PRIMARY KEY,
  owner_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan_id bigint NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  price_cents bigint NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  UNIQUE (owner_id, plan_id)
);

CREATE TABLE IF NOT EXISTS pix_charges (
  id bigserial PRIMARY KEY,
  owner_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL,                          -- store_order | credit_pack | player_license
  ref_id bigint NOT NULL DEFAULT 0,            -- id do pedido/compra/licença
  gateway text NOT NULL DEFAULT '',
  txid text NOT NULL DEFAULT '',               -- id do gateway (MP payment id) ou nosso EMV txid
  amount_cents bigint NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending',      -- pending | paid | expired | cancelled
  qr_payload text NOT NULL DEFAULT '',
  qr_base64 text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  paid_at timestamptz
);
CREATE INDEX IF NOT EXISTS pix_charges_pending_idx ON pix_charges(status, expires_at);
```
- `store_orders.status`: `pending` (esperando Pix, `line_id` vazio) → `created` (linha criada) |
  `cancelled`. Pedidos legados já nascem `created`.

### 1.3 Fluxo da vitrine
- `GET /api/store/:slug` passa a incluir `pix_enabled` (dono tem gateway configurado) e os preços em R$
  quando existirem (`store_plans`); sem preços cadastrados, a vitrine continua exibindo custo em créditos
  (comportamento atual, preservado).
- `POST /api/store/:slug/order`:
  - sem Pix configurado **ou** `pix_hold` desligado → fluxo atual (linha criada na hora, débito imediato);
  - com Pix → o padrão de `pix_hold` é **ligado** (só é ignorado se o dono desligar explicitamente) →
    cria `store_orders(status=pending, amount_cents, line_id=0)` + `pix_charges`, devolve
    `{order_id, qr_payload, qr_base64, copy_paste, amount_cents}`; **nenhum débito ainda**. Cobrança
    expira em 30 min → `status=expired` (nada a estornar).
- `GET /api/store/:slug/order/<id>/status` (público, rate limit 30/min por IP) → `{status}` para a vitrine
  consultar a cada 3 s; quando `created`, responde com as credenciais (`username/password/public_url`),
  como o fluxo atual faz.
- Pagamento confirmado (`np_pix:mark_paid/1`): transação única → `pix_charges.status=paid`,
  `store_orders.status=created`, `line_id` preenchido por `np_reseller:create_line/3` (mesmo ledger),
  `paid_at=now()`; notifica dono (Telegram, kind `store_order`) e registra em `np_log:act/5`.
- Renewal/trial: **fora do escopo da v1.3.0** (renovação por Pix fica para v1.3.1).

## 2. Pacotes de créditos para revenda

```sql
CREATE TABLE IF NOT EXISTS credit_packs (
  id bigserial PRIMARY KEY,
  owner_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL DEFAULT '',
  credits bigint NOT NULL DEFAULT 0 CHECK (credits > 0),
  price_cents bigint NOT NULL DEFAULT 0 CHECK (price_cents >= 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS credit_purchases (
  id bigserial PRIMARY KEY,
  seller_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  buyer_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pack_id bigint NOT NULL REFERENCES credit_packs(id) ON DELETE CASCADE,
  amount_cents bigint NOT NULL DEFAULT 0,
  charge_id bigint NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending',      -- pending | paid | expired | cancelled
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at timestamptz
);
```
- **Quem cria**: o superior (admin/revendedor) na página **Pagamentos → Pacotes** — nome, créditos, preço R$.
  Os pacotes aparecem apenas para os seus subordinados diretos.
- **Compra**: o sub abre **Pagamentos → Comprar créditos**, escolhe o pacote → o sistema cria
  `credit_purchases(pending)` + `pix_charges(kind=credit_pack)` com a **configuração Pix do superior** →
  QR na tela + polling de status.
- **Confirmação** (`np_pix:mark_paid/1`, kind `credit_pack`): `SELECT np_credit(seller, -credits, ...)`
  e `np_credit(buyer, +credits, ...)` na mesma transação (movimento de estoque; o Pix é a receita do
  vendedor), `credit_purchases.status=paid`, Telegram para ambos.
- Superior sem gateway configurado → o botão de compra mostra aviso "vendedor sem Pix configurado".
- Módulo: `panel/src/np_credits.erl` (`admin/4`), rotas `api/admin/payments/*` e `api/reseller/payments/*`.

## 3. Player hospedado

### 3.1 Página pública `/player`
- `web/public/player.html` (como a vitrine: HTML próprio servido por `np_http`, carimbado pelo
  `np_core:stamp/2`), bibliotecas **self-hosted** em `web/public/player-assets/` (`hls.min.js`,
  `mpegts.js`) copiadas de `node_modules` no build (`web/package.json` → script `build`), sem CDN externo.
- **Modo "Minha lista"**: login `username`/`password` da linha (`np_lines`, com o mesmo brute-force
  guard) → token de sessão do player (Valkey, 12 h) → grade de canais ao vivo + VOD da linha, tocando
  pelas URLs de stream do edge que a API Xtream já produz (`np_xtream:player_api/1`, `np_enigma2`
  `get_live_streams`); HLS via `hls.js`, `.ts` ao vivo via `mpegts.js`; EPG básico (`now playing`) se o
  endpoint existente permitir.
- **Modo "Avulso"**: exige licença paga (3.3). O cliente informa `server_url` + usuário + senha de
  qualquer provedor Xtream. **CORS**: o navegador não consegue chamar a API do terceiro → o painel faz
  proxy das chamadas JSON (`api/player/ext/*`), com whitelist `http(s)`, timeout de 10 s, cache de 60 s
  por resposta e rate limit; **o vídeo não passa pelo painel** — o `<video>` carrega a URL do terceiro
  direto (media elements não sofrem CORS).

### 3.2 APIs do player (`np_player.erl`)
- `POST api/player/login` → `{token}` · `GET api/player/live` / `api/player/vod` → grade da linha
  · `GET api/player/epg?stream=ID` → programa atual. Sessão: header `X-Player-Token`.
- `POST api/player/ext/call` `{server, action, params}` → proxy JSON autenticado por licença.
- Rate limit: login 5/min por IP; `ext/call` 30/min por licença.

### 3.3 Licença do modo avulso
```sql
CREATE TABLE IF NOT EXISTS player_licenses (
  id bigserial PRIMARY KEY,
  token text NOT NULL UNIQUE,
  owner_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'lifetime',       -- lifetime | monthly
  browser_hash text NOT NULL DEFAULT '',
  amount_cents bigint NOT NULL DEFAULT 0,
  charge_id bigint NOT NULL DEFAULT 0,
  expires_at timestamptz,                      -- NULL = vitalícia
  status text NOT NULL DEFAULT 'pending',      -- pending | paid | cancelled
  created_at timestamptz NOT NULL DEFAULT now()
);
```
- Config do **admin** (só admin): `player_ext_enabled`, `player_ext_kind` (`lifetime`|`monthly`),
  `player_ext_price_cents` (Configurações → Pagamentos → Player avulso).
- Compra: em `/player`, modo Avulso sem licença → botão "Liberar avulso por R$ X" → Pix do **admin**
  → `mark_paid` cria/estende a licença (mensal: +30 dias) → token gravado no navegador (localStorage)
  e vinculado ao `browser_hash`.

## 4. Mini player de teste (Preview.jsx)

- **mpegts.js para `.ts`** ao vivo (formato mais comum): import dinâmico; fallback para a mensagem atual
  quando o formato não é suportado.
- **Zap**: quando a página que usa `PreviewBtn` passa a lista (`channels` prop opcional), o modal mostra
  canal anterior/próximo + nome do canal em exibição.
- **Info do stream**: resolução e bitrate (quando o player reporta), botão **fullscreen**, erro mais
  claro (HTTP 000/timeout → "fonte offline ou inatingível").
- Sem mudanças de API: continua usando `POST /admin/preview` (link de 2 h, não conta conexão).

## 5. Segurança e limites

- Tokens de gateway em `?SECRET_SETTINGS` (mascarados na leitura, isolados por dono); `np_log:act/5` em
  toda confirmação de pagamento e configuração de gateway.
- Webhooks: verificação pela API do gateway (nunca confiar no corpo bruto); token secreto na URL por dono.
- Rate limits: `order/status` 30/min/IP, `player/login` 5/min/IP, `ext/call` 30/min/licença, webhook 60/min.
- Toda cobrança tem expiração (30 min) e estado terminal (`paid`/`expired`/`cancelled`); idempotência:
  `mark_paid` em cobrança já paga é no-op.
- Permissão nova `payments` (grupo Negócios; `need([<<"payments">>|_]) -> [<<"resellers">>]`); config do
  player avulso é exclusiva do admin (`settings`).
- Attribution: `/player` e todas as páginas novas carimbadas (`np_core:stamp/2`, `np-powered-by`).

## 6. Fora de escopo (v1.3.0)

Renovação por Pix · Efí/PagSeguro/Asaas (adaptadores futuros) · PWA instalável · EPG rico/favoritos no
player · pagamentos recorrentes/assinaturas · multi-moeda (só BRL, valores em centavos).

## 7. Critérios de aceite

1. Vitrine com preços + Pix MP: pedido → QR na tela → webhook aprovado → linha criada sem intervenção.
2. `pix_hold` desligado ou gateway `none`: comportamento idêntico ao da v1.2.0.
3. Sub compra pacote via Pix do superior: créditos caem no ledger dos dois lados numa única transação.
4. `/player` toca canal `.m3u8` (HLS) e `.ts` (mpegts) da própria linha; modo avulso lista e toca canais
   de um servidor Xtream externo após pagamento; sem licença, o avulso não chama o proxy.
5. Preview toca `.ts` ao vivo; build web + `erlc` sem erros; suíte do núcleo passando.
