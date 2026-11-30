#!/usr/bin/env bash
set -euo pipefail

PACKAGE="@tangle-network/traces"
VERSION="${TRACES_VERSION:-latest}"
PREFIX="${TRACES_PREFIX:-}"
run_roots=()
resolvers=()
remotes=()

usage() {
  cat <<'USAGE'
Install the traces CLI from npm.

Usage:
  curl -fsSL https://raw.githubusercontent.com/tangle-network/traces/main/install.sh | bash
  ./install.sh [--version <version>] [--prefix <dir>] [--run-root <dir>]... [--resolver <program>]... [--remote <host>]...

  --run-root DIR   a directory of Runtime run directories: `traces behavior <run id>` reads DIR/<run id>
  --resolver PROG  a producer's program that prints, for `PROG <run id>`, the files holding that run, one per line
  --remote HOST    an SSH host whose traces answers a ref that names nothing here (its runs, its sessions)
  Each list given replaces that list in ${XDG_CONFIG_HOME:-~/.config}/traces/config.json; one not given is kept.

Environment:
  TRACES_VERSION   npm version or tag to install (default: latest)
  TRACES_PREFIX    npm global prefix to use when the default is not writable
USAGE
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version)
      [ "${2:-}" ] || { echo "missing value for --version" >&2; exit 2; }
      VERSION="$2"
      shift 2
      ;;
    --prefix)
      [ "${2:-}" ] || { echo "missing value for --prefix" >&2; exit 2; }
      PREFIX="$2"
      shift 2
      ;;
    --run-root)
      [ "${2:-}" ] || { echo "missing value for --run-root" >&2; exit 2; }
      [ -d "$2" ] || { echo "--run-root $2 is not a directory" >&2; exit 2; }
      run_roots+=("$(cd "$2" && pwd -P)")
      shift 2
      ;;
    --resolver)
      [ "${2:-}" ] || { echo "missing value for --resolver" >&2; exit 2; }
      [ -f "$2" ] && [ -x "$2" ] || { echo "--resolver $2 is not an executable file" >&2; exit 2; }
      resolvers+=("$(cd "$(dirname "$2")" && pwd -P)/$(basename "$2")")
      shift 2
      ;;
    --remote)
      [ "${2:-}" ] || { echo "missing value for --remote" >&2; exit 2; }
      remotes+=("$2")
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js >=22 is required before installing traces." >&2
  exit 1
fi

node_version="$(node -e "process.stdout.write(process.versions.node)")"
node_major="${node_version%%.*}"
if [ "$node_major" -lt 22 ]; then
  echo "Node.js >=22 is required; found v$node_version." >&2
  exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "npm is required before installing traces." >&2
  exit 1
fi

install_args=(install -g "${PACKAGE}@${VERSION}")
npm_prefix="$(npm prefix -g)"
install_prefix="$npm_prefix"

if [ -n "$PREFIX" ]; then
  mkdir -p "$PREFIX"
  install_args+=(--prefix "$PREFIX")
  install_prefix="$PREFIX"
else
  if [ ! -w "$npm_prefix" ]; then
    install_prefix="$HOME/.local"
    mkdir -p "$install_prefix"
    install_args+=(--prefix "$install_prefix")
    echo "npm global prefix is not writable; installing into $install_prefix"
  fi
fi

bin_dir="$install_prefix/bin"

# Never overwrite another program's `traces`: npm links ours into lib/node_modules/@tangle-network/traces.
existing="$bin_dir/traces"
if [ -e "$existing" ] || [ -L "$existing" ]; then
  target="$(readlink "$existing" 2>/dev/null || true)"
  case "$target" in
    */lib/node_modules/@tangle-network/traces/*) ;;
    *)
      owner="${target:-a plain file, not the npm link to ${PACKAGE}}"
      {
        echo "$existing belongs to another program ($owner); traces will not overwrite it."
        echo "Either remove that program and run this again (Homebrew's traces: brew uninstall market-dot-dev/tap/traces),"
        echo "or install into another prefix and put its bin first on PATH, e.g. in ~/.zshenv:"
        echo "  ./install.sh --prefix \"\$HOME/.local\"   then   export PATH=\"\$HOME/.local/bin:\$PATH\""
      } >&2
      exit 1
      ;;
  esac
fi

npm "${install_args[@]}"

if [ -x "$bin_dir/traces" ]; then
  traces_cmd="$bin_dir/traces"
elif command -v traces >/dev/null 2>&1; then
  traces_cmd="traces"
else
  echo "Installed ${PACKAGE}@${VERSION}, but the traces binary was not found at $bin_dir/traces or on PATH." >&2
  echo "Add this to PATH: $bin_dir" >&2
  exit 1
fi

# The run roots, resolvers and remotes the CLI reads (src/run-config.ts); a list not named here is kept.
if [ "${#run_roots[@]}" -gt 0 ] || [ "${#resolvers[@]}" -gt 0 ] || [ "${#remotes[@]}" -gt 0 ]; then
  config_file="${XDG_CONFIG_HOME:-$HOME/.config}/traces/config.json"
  mkdir -p "$(dirname "$config_file")"
  node -e '
    const fs = require("node:fs")
    const [file, roots, programs, ...rest] = process.argv.slice(1)
    const runRoots = rest.slice(0, Number(roots))
    const resolvers = rest.slice(Number(roots), Number(roots) + Number(programs))
    const remotes = rest.slice(Number(roots) + Number(programs))
    let config = {}
    try { config = JSON.parse(fs.readFileSync(file, "utf8")) } catch (error) {
      if (error.code !== "ENOENT") { console.error(`${file} is not JSON; fix or remove it, then run this again`); process.exit(1) }
    }
    if (runRoots.length) config.runRoots = runRoots
    if (resolvers.length) config.resolvers = resolvers
    if (remotes.length) config.remotes = remotes
    fs.writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`)
    const list = (key) => (config[key] ?? []).join(", ") || "none"
    console.log(`traces config: ${file} (run roots: ${list("runRoots")}; resolvers: ${list("resolvers")}; remotes: ${list("remotes")})`)
  ' "$config_file" "${#run_roots[@]}" "${#resolvers[@]}" ${run_roots[@]+"${run_roots[@]}"} ${resolvers[@]+"${resolvers[@]}"} ${remotes[@]+"${remotes[@]}"}
fi

version_output="$("$traces_cmd" --version 2>/dev/null || true)"
case "$version_output" in
  traces\ [0-9]*.[0-9]*.[0-9]*) echo "$version_output" ;;
  *) echo "traces installed: $traces_cmd" ;;
esac
case ":$PATH:" in
  *":$bin_dir:"*) ;;
  *) echo "Add this to PATH for future shells: $bin_dir" ;;
esac
echo "Run: traces list --last 5"
