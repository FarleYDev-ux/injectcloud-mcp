# Smoke somente leitura

Verifique a instalação local, sem API real:

```sh
npm run build
npm test
```

Configure o cliente com a URL de staging, arquivo de API key dedicado e `INJECTCLOUD_MCP_CAPABILITIES` explicitamente vazio. Restrinja a allowlist ao app de teste. Depois cole no cliente:

> Leia o recurso injectcloud://policy. Confirme que readOnly é true e que a allowlist corresponde ao app de teste. Liste as ferramentas disponíveis e execute list_apps. Consulte get_app somente para o ID permitido. Não faça deploy, escrita, commit, restart ou exclusão; não peça nem exiba segredos.

Critérios: política correta; app permitido consultado; campos privados ausentes; ferramentas de escrita não aparecem; catálogo e política coerentes. Para testar negação por allowlist, chame `get_app` com um ID de teste fora dela: deve retornar `APP_NOT_ALLOWED`, antes da API. Não habilite escrita para testar essa recusa.

Uma consulta bem-sucedida não prova que todos os segredos possíveis serão mascarados, nem que deploy/mutações funcionam. Registre horário, versões, códigos e resultado sem valores sensíveis. Passe a escrita apenas em uma etapa separada autorizada, em app descartável.
