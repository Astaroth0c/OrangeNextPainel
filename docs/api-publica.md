# API pública (integrações)

Autenticação por **API key** (página **API** do painel → chave do revendedor) no header:

```
Authorization: Bearer SUA-API-KEY
```

Todas as respostas são JSON: sucesso `{"ok":true,…}`; erro `{"error":"mensagem"}`.
Limite padrão de requisições e as URLs base aparecem na mesma página da API.

## Criar linha (revenda programática)

```
POST /api/reseller/lines
{"package_id": 3, "username": "cliente1", "notes": "Pedido do site"}
```

Debita os créditos do dono da chave no mesmo ledger usado no painel e na loja.
Resposta: a linha criada (`username`, `password`, `expires_at`, …).

## Verificar / estender linha

```
GET  /api/reseller/lines/<id>
POST /api/reseller/lines/<id>/renew   {"package_id": 3}
```

## Loja do revendedor

Cada revendedor (e sub-revendedor) tem as mesmas rotas da loja que o admin, com escopo próprio:

```
GET/POST /api/reseller/store/settings    # vitrine (slug, nome, mensagem, pacotes, cor da marca)
GET/POST /api/reseller/store/prices      # preços em reais por pacote (Pix)
GET      /api/reseller/store/orders      # pedidos
GET      /api/reseller/payments          # cobranças Pix dele
GET      /api/reseller/packs             # pacotes de créditos à venda do superior
POST     /api/reseller/packs/buy         # compra com Pix do superior
```

## Loja pública (sem login — para o site do integrador)

```
GET  /api/store/<slug>                          # vitrine: pacotes, preços, trial, cor da marca
POST /api/store/<slug>/order                    # {"plan_id":1,"name":"…","contact":"…","coupon":"…"}
GET  /api/store/<slug>/order/<id>/status        # status do pedido (pix_pending → created)
GET  /api/renew/<token>                         # status/QR de uma renovação (link /renovar/<token>)
```

Rate limit: 10 pedidos/min por IP na loja; 30 consultas/min no status de pedido e renovação.

## Player (licença avulsa)

```
POST /api/player/license/buy                    # cria licença + cobrança Pix
GET  /api/player/license/<token>/status         # pending | paid
POST /api/player/ext/call                       # proxy Xtream {"server","username","password","action","stream_id"}
```

## Webhook de pagamento

```
POST /api/pix/webhook/<token-do-dono>           # Mercado Pago chama; a URL aparece em Pagamentos
```

Cada webhook é validado consultando a própria API do Mercado Pago antes de confirmar —
o conteúdo do POST nunca é confiado cegamente.

## Exemplo (curl)

```bash
curl -X POST https://SEU-PAINEL/api/reseller/lines \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"package_id": 3, "username": "joao"}'
```
