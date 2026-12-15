# Migração de servidor (1 clique por passo)

Migrar o OrangeNextPainel para uma máquina nova não exige reinstalar nada nem perder dados:
o próprio painel gera, baixa e restaura o pacote completo. Tudo usa a página **Backups**
(os mesmos backups automáticos diários) — nenhum acesso ao terminal é necessário.

## Passo a passo

**No servidor ANTIGO (página Backups):**

1. **Criar backup agora** — gera o dump do banco (linhas, usuários, loja, pagamentos, config).
2. **Baixar** o arquivo gerado (`.sql.gz`) para o seu computador.

**No servidor NOVO:**

3. Instale o OrangeNextPainel com o `install.sh` (mesma versão ou mais nova — ele atualiza o schema sozinho).
4. Na página **Backups**, **enviar** o arquivo baixado e **Restaurar**.

Pronto: linhas, revendedores, loja, pacotes de créditos, cobranças Pix e configurações
 voltam exatamente como estavam. As streams continuam apontando para os servidores cadastrados
— se os IPs do motor mudaram, atualize em **Servidores > Editar servidor**.

## O que migra e o que não

| Migra no backup | Não migra (refazer na mão) |
|---|---|
| Banco completo (linhas, usuários, loja, Pix, audiência, DNS, EPG…) | Certificados TLS (`nexpanel-cert` reemite sozinho) |
| Configurações do painel (Settings) | Arquivos de VOD/pastas watch (copie com rsync se houver) |
| Chave do núcleo selada (regenerada no boot do servidor novo, com `NP_INTERNAL_KEY` do `.env`) | Sessões abertas (usuários logam de novo) |

## Dica: mesmo IP ou domínio?

Se o painel novo vai ficar no mesmo domínio/IP, nada mais a fazer. Se mudar, ajuste o DNS
(página **Domínios & DNS** — o DNS dinâmico do Cloudflare atualiza o registro A sozinho) e
avise os clientes: usuário/senha das linhas continuam os mesmos.
