#!/usr/bin/env bash
# Uso local: bash examples/save-api-key.bash. Nunca passe a chave por argumento.
set -eu
umask 077
if (( $# == 0 )); then
  ic_key_path="${HOME:?}/.config/injectcloud/api.key"
elif (( $# == 2 )) && [[ "$1" == '--file' && "$2" == /* ]]; then
  ic_key_path="$2"
else
  printf '%s\n' 'Uso: bash save-api-key.bash [--file /caminho/absoluto/api.key]. Nunca passe a chave por argumento.' >&2
  exit 1
fi
ic_key_dir="$(dirname "$ic_key_path")"
if [[ -e "$ic_key_path" || -L "$ic_key_path" ]]; then
  printf '%s\n' 'O arquivo api.key já existe. Nenhum conteúdo foi alterado.' >&2
  exit 1
fi
trap 'unset ic_client_key' EXIT
printf '%s' 'Cole sua API key e pressione Enter (entrada oculta): ' >&2
IFS= read -r -s ic_client_key
printf '\n' >&2
if [[ ! "$ic_client_key" =~ ^ic_[a-f0-9]{64}$ ]]; then
  printf '%s\n' 'Formato inválido. Nenhum arquivo de chave foi criado.' >&2
  exit 1
fi
mkdir -p "$ic_key_dir"
# Noclobber também protege contra criação concorrente do destino.
if ! (set -C; printf '%s' "$ic_client_key" > "$ic_key_path") 2>/dev/null; then
  printf '%s\n' 'Não foi possível criar api.key. Arquivos existentes não são sobrescritos.' >&2
  exit 1
fi
unset ic_client_key
printf '%s\n' 'API key salva em arquivo privado. O valor não foi exibido.' >&2
