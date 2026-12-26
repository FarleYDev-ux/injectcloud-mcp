"""Exemplo opt-in da API xAI. Não executado pelos testes nem durante a instalação.

Configure XAI_API_KEY, XAI_MODEL, INJECTCLOUD_MCP_PUBLIC_URL e
INJECTCLOUD_MCP_TOKEN_FILE por seu ambiente/gerenciador de segredos.
Somente ferramentas de leitura: a integração xAI não implementa require_approval.
"""
import json
import os
from pathlib import Path
import re
import sys
from urllib.parse import urlparse
from urllib.request import Request, urlopen


def main():
    url = os.environ["INJECTCLOUD_MCP_PUBLIC_URL"]
    parsed = urlparse(url)
    if parsed.scheme != "https" or parsed.path != "/mcp" or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError("Invalid HTTPS MCP endpoint")
    token = Path(os.environ["INJECTCLOUD_MCP_TOKEN_FILE"]).read_text().strip()
    if not re.fullmatch(r"icmcp_[a-f0-9]{64}", token):
        raise ValueError("A dedicated MCP token is required")
    payload = {
        "model": os.environ["XAI_MODEL"],
        "input": "Liste meus apps na InjectCloud e informe status e métricas. Não faça alterações.",
        "tools": [{
            "type": "mcp",
            "server_label": "injectcloud",
            "server_url": url,
            "headers": {"Authorization": f"Bearer {token}"},
            "allowed_tools": ["list_apps", "get_app", "get_metrics"],
        }],
    }
    request = Request("https://api.x.ai/v1/responses", data=json.dumps(payload).encode(), headers={
        "Content-Type": "application/json",
        "Authorization": "Bearer " + os.environ["XAI_API_KEY"],
    }, method="POST")
    with urlopen(request, timeout=60) as response:
        result = json.load(response)
    # Não imprimir payload, cabeçalhos, argumentos de ferramentas nem diagnóstico bruto.
    for item in result.get("output", []):
        if item.get("type") == "message":
            for content in item.get("content", []):
                if content.get("type") == "output_text":
                    print(content.get("text", ""))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("Falha na integração xAI. Verifique configuração, credenciais e disponibilidade sem registrar segredos.", file=sys.stderr)
        sys.exit(1)
