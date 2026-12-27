#!/usr/bin/env bash
# Run from the dedicated AI Client Finder checkout, never the Mapple Codespace.
set -euo pipefail
umask 077
fail() { printf 'BLOCKED: %s\n' "$*" >&2; exit 1; }

mode="${1:---codespace}"
[[ $# -le 1 ]] || fail "Use --codespace or --local-smoke."
expected="${ACF_EXPECTED_COMMIT:-7878e3fec33705c48c4586762798f0f95e3f9a8f}"
[[ "$expected" =~ ^[a-f0-9]{40}$ ]] || fail "ACF_EXPECTED_COMMIT must be an exact commit."
[[ "$(git rev-parse HEAD 2>/dev/null)" = "$expected" ]] || fail "Wrong checkout commit; expected $expected."
repo="$(git config --get remote.origin.url || true)"
case "$repo" in
  https://github.com/BhushanVidhate-27/ai-client-finder|https://github.com/BhushanVidhate-27/ai-client-finder.git|git@github.com:BhushanVidhate-27/ai-client-finder.git) ;;
  *) fail "Wrong repository. Use only BhushanVidhate-27/ai-client-finder." ;;
esac
checkout="$(git rev-parse --show-toplevel)"
cd "$checkout"
[[ -f scripts/operator-preflight.mjs && -f package-lock.json ]] || fail "Incomplete checkout."
git diff --check
[[ -z "$(git status --porcelain)" ]] || fail "Commit the reviewed patch (or use the untouched candidate) in this isolated checkout first."
for path in .env .env.local .env.production .env.production.local; do
  [[ ! -e "$path" && ! -L "$path" ]] || fail "Remove runtime .env files from this isolated checkout before building."
done
port=3000
case "$mode" in
  --codespace)
    [[ "${CODESPACES:-}" = true && "${CODESPACE_NAME:-}" =~ ^[a-z0-9-]+$ ]] || fail "Run only in the separate private Codespace."
    [[ "$checkout" = /workspaces/* ]] || fail "Codespace checkout must be under /workspaces."
    root="/workspaces/.acf-isolated-private-$CODESPACE_NAME"
    ;;
  --local-smoke)
    # A temporary, private local rehearsal. Never forwards a port or hosts a site.
    root="$(mktemp -d /tmp/acf-start-smoke.XXXXXX)"
    port="${ACF_LOCAL_SMOKE_PORT:-37931}"
    [[ "$port" =~ ^[0-9]+$ && "$port" -ge 1024 && "$port" -le 65535 ]] || fail "Invalid local smoke port."
    ;;
  *) fail "Use --codespace or --local-smoke." ;;
esac
pid=""
cleanup() {
  if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  if [[ "$mode" = --local-smoke && "$root" = /tmp/acf-start-smoke.* && -d "$root" && ! -L "$root" ]]; then rm -rf -- "$root"; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Verify Node 24. The default Codespace image can use a different Node major.
if [[ "$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || true)" != 24 ]]; then
  if [[ "$mode" = --codespace && -s "$HOME/.nvm/nvm.sh" ]]; then
    set +u
    . "$HOME/.nvm/nvm.sh"
    nvm install 24
    nvm use 24
    set -u
  else
    fail "Install/select Node 24 (nvm install 24 && nvm use 24), then rerun."
  fi
fi
[[ "$(node -p "process.versions.node.split('.')[0]")" = 24 ]] || fail "Node 24 required."
command -v openssl >/dev/null || fail "openssl unavailable."
for path in "$root" "$root/workspaces" "$root/backup"; do
  [[ ! -L "$path" ]] || fail "Staging directory must not be a symlink."
  mkdir -p -m 700 "$path"
  [[ -d "$path" && -O "$path" ]] || fail "Staging directory not privately owned by current user."
  chmod 700 "$path"
done
secrets="$root/admin.env"
if [[ ! -e "$secrets" && ! -L "$secrets" ]]; then
  (set -o noclobber
   printf 'ADMIN_USERNAME=synthetic-operator\nADMIN_PASSWORD=%s\nSESSION_SECRET=%s\n' "$(openssl rand -hex 24)" "$(openssl rand -hex 48)" > "$secrets")
fi
[[ -f "$secrets" && ! -L "$secrets" && -O "$secrets" ]] || fail "Invalid staging credential file."
chmod 600 "$secrets"
# Only the exact keys/formats generated above may appear in the runtime env file.
[[ "$(wc -l < "$secrets" | tr -d '[:space:]')" = 3 ]] || fail "Unexpected staging credential file contents."
grep -qx 'ADMIN_USERNAME=synthetic-operator' "$secrets" || fail "Invalid staging username."
grep -Eqx 'ADMIN_PASSWORD=[0-9a-f]{48}' "$secrets" || fail "Invalid staging password."
grep -Eqx 'SESSION_SECRET=[0-9a-f]{96}' "$secrets" || fail "Invalid staging session secret."

clean=(env -i PATH="$PATH" HOME="$HOME" NEXT_TELEMETRY_DISABLED=1)
runtime=("${clean[@]}" NODE_ENV=production ACF_PILOT_OFFLINE=1 DATABASE_PATH="$root/app.sqlite" WORKSPACES_ROOT="$root/workspaces" FOLLOWUP_RUNNER_ENABLED=0 EMAIL_TRANSPORT_CONFIGURED=0)
"${runtime[@]}" node --env-file="$secrets" scripts/operator-preflight.mjs --offline

if curl --silent --connect-timeout 1 --max-time 2 "http://127.0.0.1:$port/" >/dev/null; then
  fail "Port $port is already occupied. Stop the previous app using its own terminal; no process was killed."
fi
if [[ "$mode" = --codespace ]]; then
  "${clean[@]}" npm ci --legacy-peer-deps --no-audit --no-fund
  "${clean[@]}" npm run build
else
  [[ -f .next/BUILD_ID ]] || fail "Run npm run build before local smoke."
fi
printf 'Starting synthetic-only server on 127.0.0.1:%s.\n' "$port"
"${runtime[@]}" node --env-file="$secrets" node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port "$port" > "$root/server.log" 2>&1 &
pid=$!
ready=false
for _ in $(seq 1 30); do
  kill -0 "$pid" 2>/dev/null || fail "Server exited; see private server log."
  if curl --silent --connect-timeout 1 --max-time 2 -D "$root/headers" -o "$root/response" "http://127.0.0.1:$port/api/product-sales"; then
    ready=true; break
  fi
  sleep 1
done
[[ "$ready" = true ]] || fail "Server readiness timed out."
grep -Eiq '^HTTP/1\.[01] 401' "$root/headers" || fail "Anonymous API request did not return 401."
grep -Eiq '^cache-control: private, no-store' "$root/headers" || fail "Anonymous API response lacks secure cache policy."
"${runtime[@]}" node --env-file="$secrets" -e '
  (async () => {
    const o = "http://127.0.0.1:" + process.argv[1];
    const response = await fetch(o + "/api/auth/login", {method:"POST", redirect:"manual",
      headers: {"Content-Type":"application/json", Origin:o},
      body:JSON.stringify({username:process.env.ADMIN_USERNAME,password:process.env.ADMIN_PASSWORD})});
    if (!response.ok) throw Error("login failed: " + response.status);
    const cookie=response.headers.get("set-cookie");
    if (!cookie || !cookie.includes("HttpOnly") || !cookie.includes("Secure")) throw Error("Session cookie flags missing");
    const auth=await fetch(o + "/api/product-sales", {headers:{Cookie:cookie.split(";")[0]}});
    if (!auth.ok || !auth.headers.get("cache-control")?.includes("no-store")) throw Error("Authenticated API check failed");
    console.log("LOCAL_AUTHENTICATED_API_PASS");
  })().catch(e=>{ console.error(e.message); process.exitCode=1; });
' "$port"
printf 'LOCAL_ANONYMOUS_DENIAL_AND_NO_STORE_PASS\n'
if [[ "$mode" = --local-smoke ]]; then
  printf 'LOCAL_STARTUP_SMOKE_PASS (no hosted edge or provider calls)\n'
  exit 0
fi
printf '\nKeep this terminal open while testing. Ctrl-C stops only this app.\n'
printf 'In the Codespace Ports tab, confirm port %s is Private before opening it. Never set Public.\n' "$port"
printf 'Operator username: synthetic-operator; password in private file %s (do not share or copy the session secret).\n' "$secrets"
printf 'View only the password in your own terminal: grep "^ADMIN_PASSWORD=" %q\n' "$secrets"
printf 'Hosted edge/browser and provider validation remain separate checks.\n'
wait "$pid"
