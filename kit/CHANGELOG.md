# Histórico do kit

## 1.0.1 — 18/11/2026

Corrigido depois de testar o MCP contra a API real da plataforma (a 1.0.0 só tinha sido testada com API simulada):

- **Motivo do erro visível.** Antes toda falha dizia só "HTTP 4xx. Check permissions…". Agora vem a razão da API (ex.: "API key sem permissão… escopo: deploy", "App está parada", "Restart já em andamento"), com segredos mascarados. Páginas HTML e erros 5xx continuam ocultos.
- **Escopo `deploy`.** Deploy, rebuild e commit exigem o escopo `deploy` na API key; a 1.0.0 mandava criar a chave só com `apps` e essas ferramentas falhavam com 403. Erro novo `MISSING_SCOPE` diz o escopo que falta.
- **Ferramentas de GitHub retiradas** (`list_github_repos`, `list_github_branches`, `detect_github_stack`, `sync_github_webhook`): a API não aceita API key nessas rotas e elas sempre falhavam. O `deploy_github` continua, com a URL do repositório. 27 → 23 ferramentas; 10 → 7 na leitura.
- **Arquivos em app sem deploy:** a plataforma respondia "App não encontrada"; agora responde "faça o primeiro deploy" (`NO_DEPLOY_FILES`).
- **`write_file`** usa a checagem de conflito da API: recusa salvar se o arquivo mudou entre a leitura e a escrita.
- **`npm run test:live`:** teste contra a API real, com um app descartável.


## Revisão 2 da distribuição — 05/11/2026

- Manifesto SHA-256 interno e instruções de conferência do ZIP.
- Diagnóstico de autenticação, permissões, caminhos, instalação e falhas de rede.
- Revogação e rotação separadas para API key e token HTTP.
- Guia Windows com ACL, configuração do cliente e allowlist.
- Smoke somente leitura e pré-requisitos destacados.

Somente documentação/manifesto adicionados nesta revisão. O servidor e dependências permanecem em 1.0.0; não houve publicação npm, implantação ou alteração da plataforma.

## Servidor 1.0.0

- 27 ferramentas, STDIO/HTTP, somente leitura por padrão, capacidades explícitas e allowlist.
- Apps, GitHub, arquivos, variáveis, logs, métricas e operações autorizadas.
- Commit inclui push de todas as alterações locais. Sem OAuth multiusuário ou shell interativo.
- Uma conta por instância. Sem endpoint público oficial implantado por este pacote.

Os 32 testes do núcleo já foram executados com API simulada em extração limpa. Esta revisão documental não repete nem amplia essa evidência para staging/produção ou Windows real.
