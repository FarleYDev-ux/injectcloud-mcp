# Verificar integridade

O hash SHA-256 do **ZIP final** é publicado junto ao download, fora do arquivo. Um ZIP não pode conter seu próprio hash final de forma convencional: inserir esse valor altera o ZIP e seu hash.

Antes de extrair, calcule o hash e compare todos os 64 caracteres com o valor publicado pelo distribuidor confiável.

Linux:

```sh
sha256sum injectcloud-mcp-1.0.1-clientes.zip
```

macOS:

```sh
shasum -a 256 injectcloud-mcp-1.0.1-clientes.zip
```

Windows/PowerShell:

```powershell
Get-FileHash -Algorithm SHA256 .\injectcloud-mcp-1.0.1-clientes.zip
```

Depois de extrair, `SHA256SUMS` contém os hashes de todos os arquivos do kit, exceto o próprio manifesto. Na raiz extraída, verifique os arquivos antes de instalar dependências:

```sh
sha256sum -c SHA256SUMS
```

No macOS, use `shasum -a 256 -c SHA256SUMS`. O manifesto não inclui arquivos posteriormente gerados por `npm ci` ou pelo build. Uma edição legítima de exemplos/configurações altera o hash; faça a conferência na extração original.

Hash detecta alteração, mas não autentica o autor se alguém puder substituir tanto o ZIP quanto o hash publicado. Esta entrega não tem assinatura digital de distribuição. Baixe pelo canal oficial indicado pela InjectCloud e mantenha o ZIP dos clientes separado do código completo da plataforma.
