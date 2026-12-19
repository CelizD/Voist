#!/usr/bin/env bash
# F11.06: busca secretos evidentes en los archivos versionados.
set -u
cd "$(git rev-parse --show-toplevel)"
fail=0
files=$(git ls-files | grep -v -E '(^|/)(package-lock\.json|pubspec\.lock)$|^scripts/check-secrets\.sh$')

bad_names=$(git ls-files | grep -E '(^|/)(\.env|\.env\.[a-z]+|google-services\.json|GoogleService-Info\.plist|.*\.(pem|p12|jks|keystore))$' | grep -v -E '\.env\.example$')
if [ -n "$bad_names" ]; then echo "Archivos sensibles versionados:"; echo "$bad_names"; fail=1; fi

patterns='AKIA[0-9A-Z]{16}|-----BEGIN (RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----|ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{50,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|sk_live_[0-9A-Za-z]{20,}|re_[A-Za-z0-9]{24,}'
hits=$(echo "$files" | xargs -d '\n' grep -I -n -E "$patterns" 2>/dev/null)
if [ -n "$hits" ]; then echo "Posibles secretos en el código:"; echo "$hits" | sed -E 's/(.{80}).*/\1…/'; fail=1; fi

[ $fail -eq 0 ] && echo "Sin secretos evidentes en $(echo "$files" | wc -l) archivos."
exit $fail
