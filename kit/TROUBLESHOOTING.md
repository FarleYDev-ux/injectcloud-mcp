# Diagnóstico sem expor credenciais

| Sintoma | Verificação e ação |
| --- | --- |
| HTTP 401 do gateway `/mcp` | Verifique o token `icmcp_…` no cliente e o arquivo configurado no gateway. A API key `ic_…` não autentica nesse endpoint. |
| Ferramenta retorna `UNAUTHORIZED` / status 401 da API | Confira se a API key pertence à conta correta e não foi revogada, e se a URL aponta para o ambiente certo. Um arquivo vazio/formato inválido normalmente impede a inicialização ou produz erro de configuração, antes de chegar à API. |
| `MISSING_SCOPE` | A API key não tem o escopo indicado em `requiredScopes` (deploy, rebuild e commit exigem `deploy`). Crie uma chave com esse escopo e troque o arquivo da chave; não é preciso reiniciar o MCP. |
| `CONFLICT` com `apiCode: NO_DEPLOY_FILES` | O app ainda não tem arquivos. Faça o primeiro deploy (ZIP, GitHub, template ou imagem) antes de usar as ferramentas de arquivo. |
| `FORBIDDEN` / HTTP 403 | Leia a mensagem: o motivo dado pela API aparece no erro. Confira escopo da chave, acesso ao app e limites da plataforma. No gateway, Host/Origin inválidos também produzem 403; confira domínio do proxy e URL pública. |
| Tool não encontrada / `CAPABILITY_DISABLED` | Por padrão as ferramentas de escrita ficam fora do catálogo. Habilite somente a capacidade necessária na configuração do processo MCP e reinicie apenas esse processo/cliente. Não basta exportar a variável em um terminal diferente daquele que inicia o cliente. |
| `APP_NOT_ALLOWED` | O ID está fora de `INJECTCLOUD_MCP_APP_IDS`. Confira ID e espaços. Não remova a restrição apenas para silenciar o erro. |
| Claude/Cursor não inicia | Use caminhos absolutos do Node, `dist/index.js` e arquivo de chave; confirme o build. JSON não expande `$HOME`/`~`. Mescle `mcpServers`; não apague outros servidores. No Windows consulte o arquivo de configuração efetivamente usado pelo aplicativo. |
| Arquivo de credencial não privado | Em macOS/Linux, aplique `chmod 600` ao arquivo correto e confirme que o usuário que executa o MCP consegue lê-lo. A CLI pode apresentar apenas uma mensagem genérica de configuração inválida. No Windows, use ACL; o servidor não verifica ACL automaticamente. |
| `npm ci` falha | Confira Node ≥ 22, npm, lockfile, espaço/permissões e conectividade com registry/proxy. Node antigo é uma causa possível, não o único diagnóstico. Para `ENOTEMPTY`, extraia o ZIP novamente em um diretório novo e instale ali; não apague arquivos em massa. Para timeout, investigue rede/proxy, sem desativar TLS. |
| Falta `tsc` ao compilar | Instale com `npm ci --include=dev`. O compilador e cliente de testes estão nas dependências de desenvolvimento. |
| `OUTCOME_UNKNOWN` | A mutação pode ter ocorrido. Consulte status, logs/painel e, se necessário, repositório. Não repita automaticamente. |
| `SENSITIVE_PATH`, `SENSITIVE_CONTENT` ou `REDACTED_CONTENT` | O MCP bloqueou credenciais ou uma edição que poderia perder valores ocultos. Use variáveis por `secretRef` ou um checkout confiável; não contorne o filtro renomeando segredos. |
| `CONFLICT` ao escrever | Leia o arquivo novamente; outro editor, um deploy ou o próprio app o alterou. Com `apiCode: FILE_CHANGED`, a API detectou a mudança entre a leitura e a escrita. |
| `node dist/token.js` não gera token | Informe um caminho de arquivo ainda inexistente. O gerador não imprime tokens e não sobrescreve arquivos. |
| HTTP 405 em GET `/mcp` | Esperado para o gateway stateless. Abrir a URL no navegador não é teste MCP; use um cliente compatível. `/healthz` só confirma vida do processo. |
| HTTP 429 | Aguarde; verifique excesso de requisições/concorrência. Não implemente retry automático de mutações. |

Para verificar instalação sem chamar a conta real, execute dentro de `mcp/`:

```sh
node --version
npm ci --include=dev
npm run build
npm test
```

Para suporte, envie versões de Node/SO/cliente, nome da ferramenta, código do erro, horário e passos para reproduzir. Remova tokens, valores de variáveis, cabeçalhos Authorization e conteúdo privado de logs/configs. Não envie `api.key`, `mcp.token`, dumps ou o arquivo completo de configuração contendo credenciais.

O diagnóstico local não valida DNS, TLS público, permissões da conta real ou um deploy concluído.
