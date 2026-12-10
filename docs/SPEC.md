# OrangeNextPainel — Especificação (Spec)

Versão: 1.0 · Data: 2026-12-10 · Status: aprovada pelo usuário

## 1. Visão geral

OrangeNextPainel é um fork adaptado do [NexPanel](https://github.com/Mightyjay396/nexpanel)
(AGPL-3.0): painel IPTV self-hosted com canais ao vivo, filmes, séries, linhas,
revendedores e balanceadores de carga. Este fork entrega:

1. Interface 100% em **português (pt-BR)**.
2. **Tooltips explicativos** em cada função da interface.
3. **Loja self-service** ("sub loja"): página pública onde clientes finais compram
   linhas IPTV com os créditos do revendedor.
4. **Sub-revendedores** expostos em pt-BR, cada um com loja própria.
5. **Instalação inteligente**: instalador interativo em pt-BR com detecção de
   ambiente, sugestão automática de portas e resumo final.

## 2. Base e conformidade legal

- A base é uma cópia fiel do NexPanel 1.6.2, mantida sob **AGPL-3.0** (`LICENSE`).
- `NOTICE` preservado: a atribuição **"Powered by NexPanel"** com link para o
  repositório original permanece visível no rodapé da interface (não removível).
- `panel/core/np_core.so` e `panel/core/np_core.beam` (núcleo fechado) ficam
  **intactos**; nenhuma chamada `np_core:*` é alterada, removida ou reimplementada.
- Rebranding apenas na camada visível: nome "OrangeNextPainel" na interface,
  login, documentação e instalador, com identidade laranja. Nomes internos de
  serviços/binários (`nexpanel-panel`, `nexpanel-stream`, `nexstream`) e o nome
  da aplicação Erlang permanecem inalterados para compatibilidade com o núcleo
  fechado e o mecanismo de atualização.

## 3. Interface pt-BR + tooltips

- Tradução de todos os textos visíveis de `web/src/` (páginas, menus,
  formulários, tabelas, validações, e-mails do painel) para pt-BR.
- Novo componente `Tooltip` em `web/src/ui.jsx`, reutilizável (ícone `?` com
  balão explicativo), aplicado em funções, ícones e campos-chave das páginas.
- Textos dinâmicos da API mantidos em inglês no backend quando forem
  identificadores; mensagens voltadas ao usuário traduzidas.

## 4. Loja self-service

- Nova página pública `/loja/{slug}` (sem login), servida pelo painel.
- Backend: novo módulo Erlang `np_store.erl` com rotas públicas em `np_http.erl`:
  - `GET /store/:slug` — dados da loja (nome, planos visíveis).
  - `POST /store/:slug/order` — cria linha IPTV a partir de um plano, debitando
    créditos do dono da loja; retorna usuário, senha, host e porta.
- Admin/revendedor configura a loja em nova aba em **Revendedores**:
  ativar/desativar, escolher pacotes ofertados, duração, conexões e preço em
  créditos, nome e logo da loja.
- Segurança: token secreto por loja, rate limit por IP, nenhuma credencial de
  painel exposta; pedidos visíveis no painel (aba **Pedidos da loja**).
- Schema: novas tabelas em `db/schema.sql` (`store_settings`, `store_orders`,
  `store_plans`), aplicadas de forma idempotente.

## 5. Sub-revendedores

- O NexPanel já possui hierarquia de sub-revendedores com créditos
  (permissão `create_subresellers`): esta Spec apenas a traduz para pt-BR,
  adiciona tooltips e vincula uma **loja própria por sub-revendedor**
  (o dono da loja é o revendedor/sub-revendedor selecionado).

## 6. Instalador inteligente (`install.sh`)

- Saída interativa em pt-BR: detecção de distribuição suportada, verificação de
  portas ocupadas (80/443) com **sugestão automática de portas alternativas**,
  validação de requisitos (root, arquitetura, memória, dependências) antes de
  instalar, confirmação por etapa e resumo final com endereço, usuário e senha.
- Flags existentes preservadas (`--http-port`, `--https-port`, `--version`,
  `--file`, `-y`).
- Repositório de downloads passa a ser `Astaroth0c/OrangeNextPainel`
  (env `ORANGENEXT_REPO`), com fallback documentado para os releases do
  upstream quando não houver release próprio.

## 7. CI e releases

- `release.yml` adaptado: ao enviar uma tag `v*`, o GitHub Actions compila
  Erlang + Go + web e publica o release no repositório do fork. A publicação do
  primeiro release depende de aprovação explícita do usuário.
- `install-test.yml` mantido para teste de instalação limpa.

## 8. Verificação

- Sandbox: `npm ci` + `vite build` em `web/` (build da interface).
- Backend Erlang/Go: validado pelo workflow `release.yml`/CI do GitHub
  (não compila no sandbox).
- Revisão manual dos diffs de conformidade (`panel/core/`, `NOTICE`).

## 9. Fora de escopo

- Pagamento automático (Pix/gateway) na loja — créditos são manuais na v1.
- Tradução da engine de streaming (Go) e do backend Erlang (identificadores
  internos permanecem em inglês).
