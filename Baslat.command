#!/bin/zsh
cd -- "$(dirname -- "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null 2>&1; then
  print 'Node.js bulunamadı. index.html dosyasını tarayıcıda açabilirsiniz.'
  read '?Kapatmak için Enter tuşuna basın.'
  exit 1
fi
node serve.mjs --open
