# OrangeNextPainel

OrangeNextPainel é um painel IPTV self-hosted e servidor de streaming: canais ao vivo, filmes, séries,
linhas, revendedores (com sub-revendedores) e balanceadores de carga em um único console web, **em português**.
Fala a **API Xtream Codes** (player_api.php, get.php, xmltv.php), então os apps de IPTV existentes funcionam
sem mudança, e pode **importar um painel XC_VM / XUI.one** (banco ou arquivo de backup).

> Baseado em [NexPanel](https://github.com/Mightyjay396/nexpanel) (AGPL-3.0) — **Powered by
> [NexPanel](https://github.com/Mightyjay396/nexpanel)**. Desde a v1.1.0 o painel roda com **núcleo
> próprio** (`np_core` reescrito em Erlang puro), criado por interoperabilidade — sem nenhum binário
> fechado; a atribuição obrigatória permanece visível na interface.

## Novidades do OrangeNextPainel

- **Interface 100% em português** — menus, páginas, formulários e mensagens traduzidos, tema laranja.
- **Tooltips explicativos** — cada função do painel tem um "❓" com a explicação do que ela faz e quando usar.
- **Instalação inteligente** — o `install.sh` detecta o sistema, sugere portas livres automaticamente quando
  alguma está ocupada, pergunta as opções com um resumo final em pt-BR e aceita as opções antigas
  (`--http-port`, `--https-port`, `--version`) por compatibilidade.
- **Loja self-service (sub loja)** — cada administrador, revendedor e sub-revendedor tem uma vitrine pública
  própria: um link (`/loja/SEU-SLUG`) onde o cliente escolhe o plano, informa nome e contato e recebe a linha
  na hora. Os créditos do dono da loja são debitados por pedido, e os pedidos aparecem no painel (menu **Loja**).
- **Sub-revendedores em pt-BR** — hierarquia de revenda nativa, cada um com a própria loja e seus próprios clientes.
- **Novo na 1.2.0** — DNS manager + DNS dinâmico (Cloudflare), saúde e rotação de chave do núcleo, Telegram,
  relatório financeiro e cupons da loja, teste grátis e renovação na vitrine (pt-BR/ES), Docker all-in-one,
  backup enviado por Telegram/S3 e página pública `/status`. Veja o [CHANGELOG](CHANGELOG.md).
- **Novo na 1.3.0** — **Pix automático** (Mercado Pago ou Pix estático; QR Code na vitrine e liberação da
  linha ao pagar, cada dono com o seu Pix), **pacotes de créditos** que revendedores compram do superior
  com Pix, **player web público** (`/player`: entra com a linha e assiste, ou compra uma licença avulsa
  vitalícia/mensal para usar em qualquer servidor) e mini player de teste melhorado (`.ts` ao vivo, zapear,
  tela cheia, resolução/bitrate). Veja o [CHANGELOG](CHANGELOG.md).
- **Novo na 1.4.0** — **Renovação automática via Pix** (a linha vence, o cliente recebe o link `/renovar`,
  paga o QR e a linha estende sozinha), **2FA (TOTP)** no painel, página **Audiência** (curva de 24 h, top
  canais, churn), **anticompartilhamento** (alerta e bloqueio de linha em IPs demais), **player instalável
  (PWA)** com favoritos e "continuar assistindo", **guia com catch-up** no player e **white-label** (cor da
  marca na loja/renovação/player). Veja o [CHANGELOG](CHANGELOG.md).

- **Novo na 1.4.2** — **Venda por crédito**: defina o valor do crédito em reais e os pacotes da
  vitrine saem por `créditos × valor` pagos no seu Pix; ao confirmar, a linha é criada debitando do
  seu estoque de créditos — e a nova **Tela de pacotes** (QR Code com o link da loja) manda o
  cliente comprar sozinho pelo WhatsApp/Telegram. Veja o [CHANGELOG](CHANGELOG.md).

- **Novo na 1.4.3** — **Apps (APK) do dono** publicados no `/player` (seção “Nossos aplicativos”)
  e **Ferramentas Rápidas traduzidas para o português**. Veja o [CHANGELOG](CHANGELOG.md).

- **Novo na 1.4.4** — **Webhook de eventos** (pedido na loja, venda sem estoque, novo revendedor,
  estoque baixo) para gateways de WhatsApp, n8n/Make ou qualquer sistema que receba POST. Veja o
  [CHANGELOG](CHANGELOG.md).

- **Novo na 1.5.1** — **Portal do cliente com QR na Loja**: o link `/acesso` (validade, pacote e
  renovação do cliente) agora fica visível, copiável e escaneável dentro do painel.
- **Novo na 1.5.0** — **Portal do cliente `/acesso`** (validade, pacote, renovação e player sem
  abrir o painel), **Resumo de faturamento** em Pagamentos e cache correto dos arquivos da
  interface. Veja o [CHANGELOG](CHANGELOG.md).

## Arquitetura

| Parte | Linguagem | Papel |
|---|---|---|
| `panel/` | Erlang/OTP (Cowboy) | Plano de controle: API de admin e revendedor, API Xtream, autorização, cluster, imports, EPG, backups, atualizações, loja (`np_store`) |
| `streamer/` | Go | Motor de streaming: TS/HLS/DASH ao vivo, VOD, séries, timeshift, gravações, balanceador e proxy |
| `web/` | React + Vite + Tailwind | Interface web de admin e revendedor (pt-BR) + vitrine pública da loja (`loja.html`) |
| `db/` | PostgreSQL 17 | Um único arquivo de schema, aplicado em toda instalação/atualização (idempotente) |
| | Valkey | Sessões, conexões ao vivo, caches |

Sem FFmpeg: o motor interpreta e remuxa MPEG-TS, HLS, fMP4 e DASH (inclusive ClearKey CENC/CBCS)
nativamente em Go. Detalhes: [docs/clearkey.md](docs/clearkey.md).

## Instalação

Ubuntu 22.04 / 24.04, x86_64, como root:

```bash
curl -fsSL https://raw.githubusercontent.com/Astaroth0c/OrangeNextPainel/main/install.sh | sudo bash
```

A instalação inteligente pergunta as portas (sugerindo alternativas livres), o usuário admin e mostra
um resumo antes de instalar. No final, o painel exibe o endereço, o login e a senha gerada.

Opções úteis:

```bash
--porta-http 8080 --porta-https 8081   # portas explícitas (pula as perguntas)
-y, --auto                             # modo automático, sem perguntas
--file pacote.tar.gz                   # instalar de um pacote já baixado (servidor sem HTTPS ao GitHub)
--update                               # atualizar uma instalação existente
```

Atualização: página **Atualizações** do painel (um clique) ou rodando o instalador de novo.

## Docker (all-in-one, para testes/labs)

Painel + PostgreSQL + Valkey + motor de streaming em um container:

```bash
docker compose up -d                    # baixa a imagem ghcr.io/astaroth0c/orangenexpainel:latest
docker compose logs | grep -E "Login|Senha"
```

Ou build local: `docker build -t orangenext deploy/docker`. A senha do admin aparece no primeiro log
(também em `/etc/nexpanel/nexpanel.env` no volume `nexpanel-etc`). Dados persistem em volumes.
Para produção séria prefira o `install.sh` em Ubuntu 22.04/24.04.

## A loja (sub loja)

1. No painel, abra **Loja** (menu *Negócios*, administradores e revendedores).
2. Ative a vitrine, escolha o endereço (slug), o nome, a mensagem e os **pacotes** oferecidos.
3. Divulgue o link `http://SEU-PAINEL/loja/SEU-SLUG`.
4. O cliente escolhe o plano, envia nome/contato e recebe usuário, senha e endereço na hora;
   a linha é criada com o pacote escolhido e os créditos do dono da loja são debitados.
5. Acompanhe tudo na aba **Pedidos** da própria página da Loja.

A loja é pública (sem login), com limite de 10 pedidos por minuto por IP; nenhuma credencial do
painel é exposta.

### Pagamentos (Pix)

Na versão 1.3.0 a vitrine cobra em dinheiro: abra **Pagamentos** (menu *Negócios*), escolha o gateway
(**Mercado Pago** com token de acesso, ou **Pix estático** — a sua chave Pix vira um BR Code EMV por
pedido) e defina os preços dos pacotes na aba **Preços (Pix)** da Loja. O cliente paga o QR Code na
vitrine; com Mercado Pago a linha é liberada sozinha (webhook + consulta); com Pix estático você
confirma com um clique na aba Cobranças (ou deixa em espera, se preferir revisar cada pedido).
Revendedores compram **pacotes de créditos** do superior pelo mesmo fluxo, e cada revendedor configura
o próprio Pix na sua conta.

### Player web (`/player`)

Player público incluído no painel: o cliente entra com o usuário/senha da linha e assiste ao vivo
(HLS e TS ao vivo, zapear por cima/baixo, tela cheia, resolução e bitrate na tela). Também há o modo
**avulso**: quem só quer o player compra uma licença (vitalícia ou mensal, a critério do admin) com Pix
e conecta o player a qualquer servidor Xtream compatível — o painel faz o proxy da API, sem expor o
servidor de origem ao navegador.

## Documentação

- [Spec do projeto (pt-BR)](docs/SPEC.md) — decisões e escopo do OrangeNextPainel
- [Instalação](docs/installation.md) · [Arquitetura](docs/architecture.md) · [APIs Xtream](docs/xc-compatible-apis.md)
- [Central de Segurança](docs/security-center.md) · [Servidores e proxies](docs/servers-and-proxies.md) · [Atualizações](docs/updates.md)
- [API pública](docs/api-publica.md) · [Migração de servidor](docs/migracao.md)

## Licença e atribuição

Distribuído sob a **AGPL-3.0** (veja [LICENSE](LICENSE) e [NOTICE](NOTICE)). Este projeto é um fork
adaptado do [NexPanel](https://github.com/Mightyjay396/nexpanel); a atribuição "Powered by NexPanel"
permanece visível na interface, como exige a licença. O núcleo fechado original (`panel/core/`) não é
usado nem distribuído — o `np_core` do OrangeNext é uma implementação própria em Erlang puro, escrita
por interoperabilidade (contrato levantado dos pontos de chamada e verificadores abertos, nunca do
binário).
