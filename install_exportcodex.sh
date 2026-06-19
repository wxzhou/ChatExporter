#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  ./install_exportcodex.sh [--prefix DIR] [--skip-deps] [--install-homebrew]

Installs the exportcodex command by symlinking it into a directory on PATH.

Options:
  --prefix DIR          Install the exportcodex symlink into DIR.
  --skip-deps           Do not check or install node/sqlite3 dependencies.
  --install-homebrew    On macOS, install Homebrew automatically if it is missing.
  -h, --help            Show this help.
EOF
}

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
PREFIX=""
SKIP_DEPS=0
INSTALL_HOMEBREW=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --prefix)
      PREFIX="${2:-}"
      if [ -z "$PREFIX" ]; then
        echo "Error: --prefix requires a directory." >&2
        exit 2
      fi
      shift 2
      ;;
    --skip-deps)
      SKIP_DEPS=1
      shift
      ;;
    --install-homebrew)
      INSTALL_HOMEBREW=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

has_cmd() {
  command -v "$1" >/dev/null 2>&1
}

default_prefix() {
  if has_cmd brew; then
    local brew_prefix
    brew_prefix="$(brew --prefix 2>/dev/null || true)"
    if [ -n "$brew_prefix" ]; then
      echo "$brew_prefix/bin"
      return
    fi
  fi

  if [ -d /usr/local/bin ] && [ -w /usr/local/bin ]; then
    echo /usr/local/bin
    return
  fi

  if [ -d /opt/homebrew/bin ] && [ -w /opt/homebrew/bin ]; then
    echo /opt/homebrew/bin
    return
  fi

  echo "$HOME/.local/bin"
}

ensure_homebrew() {
  if has_cmd brew; then
    return
  fi

  if [ "$(uname -s)" != "Darwin" ]; then
    echo "Error: Homebrew is not installed. Install Node.js and sqlite3 manually, then rerun this script." >&2
    exit 1
  fi

  if [ "$INSTALL_HOMEBREW" -ne 1 ]; then
    cat >&2 <<'EOF'
Error: Homebrew is not installed.

Install Homebrew first:
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"

Or rerun this installer with:
  ./install_exportcodex.sh --install-homebrew
EOF
    exit 1
  fi

  echo "Installing Homebrew..."
  NONINTERACTIVE=1 /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
  eval "$(/opt/homebrew/bin/brew shellenv 2>/dev/null || /usr/local/bin/brew shellenv)"
}

ensure_dependency() {
  local command_name="$1"
  local brew_package="$2"

  if has_cmd "$command_name"; then
    return
  fi

  ensure_homebrew
  echo "Installing $brew_package with Homebrew..."
  brew install "$brew_package"

  if ! has_cmd "$command_name"; then
    echo "Error: $command_name is still not available after installing $brew_package." >&2
    exit 1
  fi
}

if [ "$SKIP_DEPS" -ne 1 ]; then
  ensure_dependency node node
  ensure_dependency sqlite3 sqlite
fi

if [ -z "$PREFIX" ]; then
  PREFIX="$(default_prefix)"
fi

mkdir -p "$PREFIX"
ln -sf "$SCRIPT_DIR/exportcodex" "$PREFIX/exportcodex"

echo "Installed exportcodex -> $PREFIX/exportcodex"

case ":$PATH:" in
  *":$PREFIX:"*) ;;
  *)
    cat <<EOF

Note: $PREFIX is not currently on PATH.
Add this to your shell profile if needed:
  export PATH="$PREFIX:\$PATH"
EOF
    ;;
esac

echo
echo "Try:"
echo "  exportcodex"
