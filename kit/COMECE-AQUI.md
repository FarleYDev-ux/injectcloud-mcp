# MCP InjectCloud 1.0.1 — configuração para clientes

**Pré-requisitos:** Node.js ≥ 22, npm, conta InjectCloud e API key dedicada com escopo `apps` (e `deploy`, só se for habilitar deploy, rebuild ou commit).

**Kit de distribuição — 1.0.1:** comece por [INTEGRIDADE.md](INTEGRIDADE.md). Consulte [TROUBLESHOOTING.md](TROUBLESHOOTING.md), [REVOGAR-E-ROTACIONAR.md](REVOGAR-E-ROTACIONAR.md) e [WINDOWS-E-ALLOWLIST.md](WINDOWS-E-ALLOWLIST.md). Novidades em [CHANGELOG.md](CHANGELOG.md).

Este pacote contém somente o MCP, seu código, testes e exemplos. Não contém o backend, frontend, banco ou credenciais da InjectCloud. Não é uma extensão instalada automaticamente nem um serviço MCP público já hospedado.

Cada conta executa sua própria instância com sua própria API key. O padrão é somente leitura. Não use uma instância com chave administrativa para atender várias contas.

## Onde está o MCP InjectCloud?

Ele está na pasta `mcp/` deste ZIP. Instale Node.js 22 ou superior. O pacote não foi publicado no npm; não use `npx @injectcloud/mcp-server` presumindo que existe uma publicação oficial.

Na pasta extraída, instale as dependências, compile e valide o servidor:

```sh
cd /caminho/absoluto/injectcloud-mcp-1.0.1/mcp
npm ci --include=dev
npm run build
npm test
```

Crie uma API key dedicada na sua conta InjectCloud, com escopo `apps`. O backend atual também aceita esse escopo nas rotas de variáveis; não existe escopo backend separado `apps:read`. A proteção somente leitura é aplicada pelo MCP.

**Deploy, rebuild e commit exigem também o escopo `deploy`** na API key. Sem ele, essas ferramentas respondem `MISSING_SCOPE` dizendo o escopo que falta. Use uma chave só com `apps` para consulta e crie outra com `apps,deploy` quando for habilitar deploy.

Em macOS/Linux com Bash, grave a chave sem exibi-la nem incluí-la no histórico. O auxiliar valida o formato antes de criar o arquivo e recusa sobrescrever uma chave existente:

```sh
bash examples/save-api-key.bash
```

O arquivo será `$HOME/.config/injectcloud/api.key`, criado com permissão `0600`. Guarde-o fora do repositório. Se já existir, use-o ou faça uma rotação planejada; não apague sua chave automaticamente. No Windows, provisione o arquivo com o gerenciador de segredos e permissões privadas do seu usuário; o auxiliar Bash não configura ACLs do Windows.

## Como configurar no Claude Desktop?

Abra as configurações de desenvolvedor e use **Edit Config** para localizar a configuração da sua instalação. Nas interfaces mais novas, o gerenciamento de servidores locais também aparece na seção de extensões do aplicativo. Use a configuração de servidor local, não uma URL fictícia de conector remoto.

Mescle a entrada abaixo em `mcpServers`, mantendo os outros servidores. Troque ambos os caminhos por caminhos absolutos reais. No Windows, use barras `/` ou escape `\\` no JSON.

```json
{
  "mcpServers": {
    "injectcloud": {
      "command": "node",
      "args": ["/CAMINHO/ABSOLUTO/injectcloud-mcp-1.0.1/mcp/dist/index.js", "--stdio"],
      "env": {
        "INJECTCLOUD_API_URL": "https://injectcloud.space/api",
        "INJECTCLOUD_API_KEY_FILE": "/CAMINHO/PRIVADO/api.key",
        "INJECTCLOUD_MCP_CAPABILITIES": ""
      }
    }
  }
}
```

Se necessário, troque `node` pelo caminho absoluto do executável. O JSON não expande automaticamente `$HOME` ou `~`: escreva o caminho completo. Encerre e abra novamente o cliente. O cliente inicia o processo STDIO; não é necessário manter uma segunda instância aberta no terminal.

## Como configurar no Cursor?

Mescle a mesma entrada no arquivo global `~/.cursor/mcp.json`, para disponibilizá-la aos seus projetos, ou use `.cursor/mcp.json` em um projeto específico. Há uma cópia adaptável em `mcp/examples/cursor.json`. Não versione credenciais nem o arquivo `api.key`.

## Primeiro teste, somente leitura

Peça ao assistente: “Leia injectcloud://policy, confirme que está em somente leitura e liste meus apps sem alterar nada”. Depois, consulte `get_app` de um app de teste.

Verifique a política e o catálogo: ferramentas de escrita não devem estar disponíveis. Se configurar `INJECTCLOUD_MCP_APP_IDS` com IDs separados por vírgula, somente esses apps devem aparecer e chamadas para outros IDs devem ser recusadas. Essa restrição também oculta criação de apps e descoberta de repositórios da conta.

O endereço `https://injectcloud.space/api` aponta para a plataforma real. Para homologação, substitua-o explicitamente pelo endereço da sua API de staging, terminando em `/api`. Os testes automatizados do pacote usam API simulada e não comprovam o acesso da sua conta.

## HTTP para clientes remotos

Só use este modo se o cliente aceitar MCP Streamable HTTP com Bearer estático. É preciso hospedar sua própria instância e configurar HTTPS. Não há OAuth multiusuário nesta versão.

Crie um token exclusivo do gateway, fornecendo obrigatoriamente o caminho de destino; o gerador não imprime o token nem sobrescreve arquivo existente:

```sh
node dist/token.js "$HOME/.config/injectcloud/mcp.token"
```

Configure os caminhos e o domínio HTTPS da sua própria instância e inicie o serviço em loopback:

```sh
export INJECTCLOUD_API_URL="https://injectcloud.space/api"
export INJECTCLOUD_API_KEY_FILE="$HOME/.config/injectcloud/api.key"
export INJECTCLOUD_MCP_TOKEN_FILE="$HOME/.config/injectcloud/mcp.token"
export INJECTCLOUD_MCP_PUBLIC_URL="https://mcp.example.com/mcp"
export INJECTCLOUD_MCP_HOST="127.0.0.1"
export INJECTCLOUD_MCP_PORT="3100"
export INJECTCLOUD_MCP_CAPABILITIES=""
node dist/index.js --http
```

`mcp.example.com` é apenas um exemplo. O proxy deve encaminhar para `127.0.0.1:3100`, com o mesmo hostname configurado. Consulte `mcp/examples/nginx-location.conf`; não substitua vhosts existentes por esse trecho sem validar a configuração.

O cliente remoto recebe o token `icmcp_…`, nunca a API key `ic_…`. Se forem usadas várias instâncias no mesmo host, cada uma precisa de credenciais próprias, porta disponível e roteamento correspondente. HTTPS e proxy não transformam uma instância em multiusuário.

## Habilitar operações adicionais

| Uso | Capacidades |
| --- | --- |
| Somente consulta | String vazia explícita |
| Editar arquivos, variáveis e deploy | `files:write,env:write,deploy` (API key com escopos `apps` e `deploy`) |
| Criar apps | `apps:write`; indisponível com allowlist de apps |
| Iniciar/parar/reiniciar/aplicar variáveis | `lifecycle` |
| Commit e push de todas as mudanças | `git:write` (API key com escopo `deploy`) |
| Exclusões | `delete` |

Habilite apenas o necessário, primeiro em app descartável. `confirm: true` é uma declaração do cliente, não comprovação de aprovação humana; use o controle de aprovação do cliente. Uma falha de rede após mutação pode significar que ela ocorreu: confira o estado antes de tentar novamente.

Não há shell interativo. Logs e arquivos podem conter dados sensíveis: o mascaramento é defensivo, sem garantia de reconhecer todo segredo. Antes de salvar, o MCP confere o SHA-256 e a API recusa a escrita se o arquivo mudou nesse meio-tempo. O commit inclui push de todas as alterações locais.

## O que foi validado

Na 1.0.1, o MCP foi testado contra a API real da plataforma (build local), não só contra uma API simulada: as 23 ferramentas funcionam ou devolvem o motivo dado pela API. `npm test` (38 testes) usa API simulada; `npm run test:live` repete o teste contra a sua conta, com um app descartável (veja `mcp/README.md`). Os exemplos de cliente exigem configuração com sua conta; não houve teste com conta real de Claude/Cursor.

Documentação oficial consultada em 05/11/2026:

- Claude/MCP: https://modelcontextprotocol.io/docs/develop/connect-local-servers
- Servidores locais no Claude: https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop
- Cursor: https://cursor.com/docs/mcp

Detalhes técnicos e limitações completas: `mcp/README.md` e `mcp/VALIDATION.md`.
