#!/bin/bash
# Static checks run by CI on every push (and locally: scripts/lint.sh).
#   - shell scripts parse with busybox ash (the router's shell)
#   - LuCI JavaScript parses (node --check)
#   - menu.d / acl.d / other JSON is valid
#   - Python scripts compile
#   - no secrets: private keys, Telegram bot tokens, filled-in passwords
set -uo pipefail
cd "$(dirname "$0")/.."

fail=0
ok() { printf '  ok   %s\n' "$1"; }
bad() { printf '  FAIL %s\n' "$1"; fail=$((fail + 1)); }

if command -v busybox >/dev/null; then SH=(busybox ash); else SH=(bash --posix); fi

echo "== shell syntax (${SH[*]})"
n=0; e=0
while IFS= read -r f; do
	head -c 2 "$f" | grep -q '#!' || continue
	first=$(head -n 1 "$f")
	case "$first" in *bash*) chk=(bash -n) ;; */sh*|*rc.common*) chk=("${SH[@]}" -n) ;; *) continue ;; esac
	n=$((n + 1))
	if ! out=$("${chk[@]}" "$f" 2>&1); then e=$((e + 1)); echo "     $f: $out"; fi
done < <(git ls-files package target scripts | grep -vE '\.(js|json|py|c|h|md|png|svg|css|ut|uc|po|pot|lmo|txt)$')
[ $e -eq 0 ] && ok "$n shell scripts parse" || bad "$e of $n shell scripts do not parse"

echo "== JavaScript (node --check)"
n=0; e=0
while IFS= read -r f; do
	n=$((n + 1))
	if ! out=$(node --check "$f" 2>&1); then e=$((e + 1)); echo "     $out" | head -n 3; fi
done < <(git ls-files 'package/*.js')
[ $e -eq 0 ] && ok "$n JavaScript files parse" || bad "$e of $n JavaScript files do not parse"

echo "== JSON"
n=0; e=0
while IFS= read -r f; do
	n=$((n + 1))
	python3 -I -c 'import json,sys; json.load(open(sys.argv[1]))' "$f" 2>/dev/null || { e=$((e + 1)); echo "     $f"; }
done < <(git ls-files 'package/*.json' 'target/*.json')
[ $e -eq 0 ] && ok "$n JSON files valid" || bad "$e of $n JSON files invalid"

echo "== Python"
n=0; e=0
while IFS= read -r f; do
	n=$((n + 1))
	python3 -I -c 'import sys; compile(open(sys.argv[1]).read(), sys.argv[1], "exec")' "$f" 2>/dev/null || { e=$((e + 1)); echo "     $f"; }
done < <(git ls-files '*.py')
[ $e -eq 0 ] && ok "$n Python files compile" || bad "$e of $n Python files do not compile"

echo "== menu entries point at existing views"
e=0
while IFS= read -r f; do
	for v in $(python3 -I -c '
import json,sys
for k,m in json.load(open(sys.argv[1])).items():
    a=m.get("action",{})
    if a.get("type")=="view": print(a["path"])' "$f"); do
		ls package/*/htdocs/luci-static/resources/view/"$v".js >/dev/null 2>&1 && continue
		# views of packages from the OpenWrt feeds are not in this repository
		grep -rqs "\"$v\"" "$f" || true
		case "$f" in package/luci-app-mt6890/*|package/luci-app-sipgw/*) e=$((e + 1)); echo "     $f -> $v.js missing" ;; esac
	done
done < <(git ls-files 'package/*/menu.d/*.json')
[ $e -eq 0 ] && ok "fork menu entries resolve" || bad "$e fork menu entries without a view"

echo "== secrets"
e=0
if git grep -nIE -- '-----BEGIN ([A-Z]+ )?PRIVATE KEY-----' -- . ':!scripts/lint.sh' >/dev/null; then bad "private key in the tree"; e=1; fi
if git grep -nIE '\b[0-9]{8,10}:AA[A-Za-z0-9_-]{30,}\b' -- . ':!scripts/lint.sh' >/dev/null; then bad "Telegram bot token in the tree"; e=1; fi
if git grep -nIE "option (secret|password|token|key) '[^'<]{6,}'" -- 'package/*/etc/config/*' 'package/*/root/etc/config/*' 'target/*/etc/config/*' >/dev/null; then
	bad "filled-in secret in a default config"; e=1; fi
[ $e -eq 0 ] && ok "no secrets found"

echo
[ $fail -eq 0 ] && echo "lint: all passed" || echo "lint: $fail check(s) failed"
exit $((fail > 0))
