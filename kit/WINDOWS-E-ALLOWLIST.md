# Windows e allowlist

Use Windows com filesystem que suporte ACLs (por exemplo, NTFS), Node ≥ 22 e o mesmo usuário para provisionar a chave e executar o cliente. Não use pasta compartilhada nem unidade sem ACL. O procedimento abaixo é documentação revisada, **não executada em Windows nesta entrega**.

## Arquivos de configuração

- Claude Desktop: localização tradicional `%APPDATA%\Claude\claude_desktop_config.json`. Prefira abrir a configuração pela interface do aplicativo; instalações empacotadas podem usar outro diretório.
- Cursor: `%USERPROFILE%\.cursor\mcp.json` para configuração global; `.cursor/mcp.json` no projeto para configuração local.

Mescle a entrada `injectcloud` sem remover outros servidores. Use `C:/...` no JSON, ou escape cada barra invertida como `\\`. Variáveis como `%USERPROFILE%` não são automaticamente expandidas dentro desses caminhos JSON.

## Criar arquivo privado sem Bash

No PowerShell do usuário do cliente, crie uma pasta nova, retire permissões herdadas, conceda acesso apenas ao SID desse usuário e confira a ACL **antes de pedir a chave**. O arquivo novo herdará essa ACL. O comando imprime somente o caminho, nunca a chave:

```powershell
$ErrorActionPreference = 'Stop'
$icSid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$icDir = Join-Path $env:LOCALAPPDATA ('InjectCloudMCP-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $icDir | Out-Null
icacls.exe $icDir /inheritancelevel:r /grant:r "*${icSid}:(OI)(CI)F" | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Falha ao configurar ACL; não forneça a chave.' }
$icAcl = Get-Acl -LiteralPath $icDir
$icRules = @($icAcl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]))
if (-not $icAcl.AreAccessRulesProtected -or $icRules.Count -eq 0) { throw 'ACL não protegida.' }
foreach ($icRule in $icRules) {
    if ($icRule.IdentityReference.Value -ne $icSid -or $icRule.IsInherited -or
        $icRule.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) {
        throw 'ACL inesperada; não forneça a chave.'
    }
}
$icSecret = Read-Host 'Cole a API key' -AsSecureString
$icPlain = $null
$icBytes = $null
$icStream = $null
try {
    $icPlain = [System.Net.NetworkCredential]::new('', $icSecret).Password
    if ($icPlain -cnotmatch '^ic_[a-f0-9]{64}$') { throw 'Formato inválido.' }
    $icFile = Join-Path $icDir 'api.key'
    $icStream = [System.IO.File]::Open($icFile, [System.IO.FileMode]::CreateNew,
        [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
    $icBytes = [System.Text.Encoding]::UTF8.GetBytes($icPlain)
    $icStream.Write($icBytes, 0, $icBytes.Length)
    $icStream.Dispose()
    $icStream = $null
    Write-Output ('Arquivo criado: ' + $icFile)
} finally {
    if ($null -ne $icStream) { $icStream.Dispose() }
    if ($null -ne $icBytes) { [Array]::Clear($icBytes, 0, $icBytes.Length) }
    $icPlain = $null
    $icSecret.Dispose()
}
```

O token precisa existir em memória durante o uso. Limpar variáveis não garante apagar todas as cópias de memória. ACL não protege contra administrador local que tome posse nem contra software executado como o próprio usuário; use proteção do dispositivo/criptografia em repouso. O MCP não valida ACLs do Windows automaticamente.

## Exemplo com allowlist

Substitua os caminhos, a pasta privada gerada e os IDs por valores reais. Só estes apps ficam acessíveis pelo MCP; criação de app e descoberta global de repositórios ficam indisponíveis.

```json
{
  "mcpServers": {
    "injectcloud": {
      "command": "C:/Program Files/nodejs/node.exe",
      "args": ["C:/Users/SEU_USUARIO/InjectCloud/mcp/dist/index.js", "--stdio"],
      "env": {
        "INJECTCLOUD_API_URL": "https://injectcloud.space/api",
        "INJECTCLOUD_API_KEY_FILE": "C:/Users/SEU_USUARIO/AppData/Local/InjectCloudMCP-PASTA_GERADA/api.key",
        "INJECTCLOUD_MCP_CAPABILITIES": "",
        "INJECTCLOUD_MCP_APP_IDS": "ID_APP_TESTE_1,ID_APP_TESTE_2"
      }
    }
  }
}
```

Para staging, troque a URL da API; o exemplo acima aponta para produção. A allowlist restringe esta instância, não reduz as permissões da API key fora dela. Excluir a variável libera o conjunto de apps acessíveis à chave; defini-la como string vazia é configuração inválida.

Fontes oficiais: [icacls](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/icacls), [Read-Host](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.utility/read-host), [MCP no Cursor](https://cursor.com/docs/mcp), [servidores locais no Claude](https://modelcontextprotocol.io/docs/develop/connect-local-servers).
