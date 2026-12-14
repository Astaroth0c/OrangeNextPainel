# Integração com XC_VM Organizer

## Papel do painel

O XC_VM Organizer prepara, corrige, valida e versiona fontes M3U/XMLTV. O OrangeNextPainel recebe um catálogo já revisado e aprovado.

## Limite da API atualmente documentada

A documentação `docs/xc-compatible-apis.md` descreve:
- `/trial_api` e `/line_api` para gestão de linhas/testes;
- `/xaapi/stream/...` para controle XAccel de canais/slots;
- endpoints Xtream para consumo de playlists e EPG por clientes.

Essas interfaces não documentam uma API de ingestão administrativa de catálogo M3U. O endpoint Xtream é saída para clientes e XAccel altera fontes de slots já configurados; nenhum dos dois deve ser usado como substituto de importação de catálogo.

## Requisitos para a futura API de ingestão

- Endpoint administrativo versionado, autenticado por token dedicado e permissões específicas.
- HTTPS, allowlist opcional, rotação/revogação de token e auditoria.
- Operação de prévia que devolva contagens, conflitos, categorias e alterações propostas.
- Upsert idempotente por identificador estável de origem, com política explícita para colisões.
- Lotes limitados, importação retomável e chave de idempotência por publicação.
- Preservar registros existentes ausentes da fonte, salvo política de sincronização destrutiva explicitamente configurada.
- Validar URLs, metadados e categorias no servidor.
- Resultado por item, para o Organizer reconciliar falhas sem reenviar todo o catálogo.
- Importação de EPG/XMLTV separada da importação de streams.
- Testes de contrato e auditoria de alterações.

## Não usar para ingestão

Não enviar M3U para `get.php`, `playlist`, `player_api.php` ou XMLTV de saída. Não usar `xaapi dynamic-url` como mecanismo de criação/atualização de catálogo: ele controla fontes de slots XAccel, não o catálogo de streams.
