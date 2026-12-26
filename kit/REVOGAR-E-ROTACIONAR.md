# Revogar e rotacionar credenciais

## Se houve vazamento

1. Revogue imediatamente a API key afetada na seção **API Keys** do painel InjectCloud. Identifique-a pelo nome/registro da chave; não cole o segredo em tickets. Isso pode interromper o MCP: a prioridade é bloquear o acesso comprometido.
2. Se o token HTTP `icmcp_…` vazou, interrompa somente o gateway MCP afetado ou bloqueie seu acesso no proxy até trocar o token. Não pare a API da plataforma nem containers dos clientes.
3. Revise operações recentes da conta. Apagar uma mensagem ou arquivo local **não revoga** uma credencial. Revogação também não desfaz operações já realizadas.
4. Crie credenciais novas, dedicadas à conta correta e com os menores escopos necessários. Nunca reative uma credencial exposta.

## Troca planejada de API key

Crie uma nova API key no painel. Em Bash/macOS/Linux, grave-a em um arquivo novo, sem sobrescrever o atual:

```sh
bash examples/save-api-key.bash --file "$HOME/.config/injectcloud/api-next.key"
```

Esse comando é executado dentro de `mcp/`, recebe a chave por entrada oculta e cria arquivo `0600`. Se o destino existir, escolha outro nome privado. No Windows, siga o guia de ACL e crie outra pasta privada.

Atualize `INJECTCLOUD_API_KEY_FILE` para o novo caminho e reinicie somente o processo MCP/cliente que o inicia. Mantenha `INJECTCLOUD_MCP_CAPABILITIES=""` no smoke. Confirme `policy` → `list_apps` → `get_app` do app de teste. Então revogue a chave antiga no painel e remova **somente o arquivo antigo identificado**, quando nenhum processo precisar dele. Não use exclusão recursiva ou curingas.

Em caso de vazamento, a revogação vem antes do teste da nova chave, mesmo com indisponibilidade temporária. Para rotação planejada sem incidente, teste a nova antes de revogar a antiga.

## Troca do token HTTP

Gere outro token MCP em arquivo novo:

```sh
node dist/token.js "$HOME/.config/injectcloud/mcp-next.token"
```

Atualize `INJECTCLOUD_MCP_TOKEN_FILE` no servidor e a credencial Bearer no cliente remoto pelo mecanismo seguro do cliente. Reinicie somente o MCP e confira que o token antigo é recusado. Esse token não é gerenciado pela tela API Keys da plataforma; ele autentica o gateway dedicado.

Arquivos de credenciais são relidos nas requisições. A troca do **caminho configurado** exige reinício do processo; a rotação atômica do conteúdo no mesmo caminho pode ser feita por um gerenciador de segredos. Não grave parcialmente o arquivo enquanto o MCP o utiliza.

Não envie valores de chave/token ao chat, argumentos de terminal, commits ou logs. ACL/0600 restringem acesso, mas não criptografam o arquivo em repouso.
