#!/bin/sh
# Installs the `riskbound` command, which runs Riskbound on your own machine.
#
#   curl -fsSL https://riskbound.ai/install.sh | sh
#   curl -fsSL https://riskbound.ai/install.sh | sh -s -- --dry-run
#
# Read it first if you like: it is short. What it does:
#   1. Checks for Docker, which Riskbound runs in. It only warns if Docker is
#      missing or stopped, since the command itself does not need it.
#   2. Downloads the prebuilt `riskbound` binary for your system from the
#      GitHub release, checks it against the release's SHA256SUMS, and puts
#      it in ~/.local/bin. If there is no binary for your system, it runs
#      `npm install -g riskbound` into the same place instead.
#   3. Prints the two commands that start Riskbound.
#
# It never uses sudo unless you pass --sudo, and it sends nothing anywhere:
# the only requests are the downloads from GitHub (or npm).
#
# Options:
#   --dry-run          Print what would happen and change nothing
#   --version <tag>    Install this release, for example v0.1.0. Default: latest
#   --dir <path>       Where to put the command. Default: ~/.local/bin
#   --sudo             Use sudo to write to --dir (for /usr/local/bin)
#   --npm              Skip the binary and install with npm
#
# Environment: RISKBOUND_REPO (default riskboundhq/riskbound) names the GitHub
# repository the release comes from. RISKBOUND_INSTALL_DIR is the same as --dir.

# Everything is inside main, called on the last line, so a download cut
# short runs nothing.

set -eu

REPO="${RISKBOUND_REPO:-riskboundhq/riskbound}"
INSTALL_DIR="${RISKBOUND_INSTALL_DIR:-$HOME/.local/bin}"
VERSION="latest"
DRY_RUN=0
USE_SUDO=0
FORCE_NPM=0

say() { printf '%s\n' "$*"; }
warn() { printf 'riskbound install: %s\n' "$*" >&2; }
die() { warn "$*"; exit 1; }

# Runs a command, or only prints it with --dry-run.
run() {
  if [ "$DRY_RUN" = 1 ]; then
    say "  would run: $*"
  else
    "$@"
  fi
}

# Like run, with sudo in front when --sudo was given.
run_priv() {
  if [ "$USE_SUDO" = 1 ]; then run sudo "$@"; else run "$@"; fi
}

has() { command -v "$1" >/dev/null 2>&1; }

usage() {
  cat <<'EOF'
Installs the riskbound command.

  sh install.sh [--dry-run] [--version <tag>] [--dir <path>] [--sudo] [--npm]

  --dry-run          Print what would happen and change nothing
  --version <tag>    Install this release, for example v0.1.0. Default: latest
  --dir <path>       Where to put the command. Default: ~/.local/bin
  --sudo             Use sudo to write to --dir (for /usr/local/bin)
  --npm              Skip the binary and install with npm
EOF
}

parse_args() {
  while [ $# -gt 0 ]; do
    case "$1" in
      --dry-run) DRY_RUN=1 ;;
      --sudo) USE_SUDO=1 ;;
      --npm) FORCE_NPM=1 ;;
      --version)
        [ $# -ge 2 ] || die "--version needs a value, for example v0.1.0"
        VERSION="$2"
        shift
        ;;
      --dir)
        [ $# -ge 2 ] || die "--dir needs a path"
        INSTALL_DIR="$2"
        shift
        ;;
      -h | --help)
        usage
        exit 0
        ;;
      *) die "unknown option: $1 (see --help)" ;;
    esac
    shift
  done
}

check_docker() {
  if ! has docker; then
    warn "Docker is not installed. Riskbound runs in Docker, so install it before"
    warn "'riskbound up': https://docs.docker.com/get-docker/"
    return
  fi
  if ! docker info >/dev/null 2>&1; then
    warn "Docker is installed but not running, or this user may not use it."
    warn "Start Docker Desktop, or on Linux: sudo systemctl start docker"
    return
  fi
  if ! docker compose version >/dev/null 2>&1; then
    warn "Docker Compose v2 is missing. Install the docker-compose-plugin package."
    return
  fi
  say "Docker: found, running, with Compose v2."
}

# Prints darwin-arm64, linux-x64 and so on, or nothing for other systems.
platform() {
  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) return 0 ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) arch=x64 ;;
    arm64 | aarch64) arch=arm64 ;;
    *) return 0 ;;
  esac
  printf '%s-%s' "$os" "$arch"
}

sha256_of() {
  if has sha256sum; then
    sha256sum "$1" | cut -d' ' -f1
  elif has shasum; then
    shasum -a 256 "$1" | cut -d' ' -f1
  else
    return 1
  fi
}

download() {
  if has curl; then
    curl -fsSL --proto '=https' --tlsv1.2 -o "$2" "$1"
  elif has wget; then
    wget -q -O "$2" "$1"
  else
    return 1
  fi
}

# Tries the prebuilt binary. Returns 1, having installed nothing, if there
# is none for this system or it cannot be checked.
install_binary() {
  plat="$(platform)"
  if [ -z "$plat" ]; then
    warn "No prebuilt binary for $(uname -s) $(uname -m)."
    return 1
  fi
  if [ "$VERSION" = latest ]; then
    base="https://github.com/$REPO/releases/latest/download"
  else
    base="https://github.com/$REPO/releases/download/$VERSION"
  fi
  file="riskbound-$plat"
  say "Downloading $base/$file"
  if [ "$DRY_RUN" = 1 ]; then
    say "  would check it against $base/SHA256SUMS"
    say "  would install it as $INSTALL_DIR/riskbound"
    return 0
  fi

  tmp="$(mktemp -d)"
  # Removed on any exit.
  trap 'rm -rf "$tmp"' EXIT INT TERM
  if ! download "$base/$file" "$tmp/riskbound" || ! download "$base/SHA256SUMS" "$tmp/SHA256SUMS"; then
    warn "Could not download the binary or its checksums."
    return 1
  fi
  want="$(grep " $file\$" "$tmp/SHA256SUMS" | cut -d' ' -f1 || true)"
  got="$(sha256_of "$tmp/riskbound" || true)"
  # Fail closed: a binary that cannot be checked is not installed.
  if [ -z "$want" ] || [ -z "$got" ] || [ "$want" != "$got" ]; then
    warn "The downloaded binary did not match SHA256SUMS. Not installing it."
    return 1
  fi
  chmod 755 "$tmp/riskbound"
  run_priv mkdir -p "$INSTALL_DIR"
  run_priv mv "$tmp/riskbound" "$INSTALL_DIR/riskbound"
  say "Installed $INSTALL_DIR/riskbound"
}

# npm puts the command in <prefix>/bin, so the prefix is the folder above
# INSTALL_DIR. No global npm folder, so no sudo.
install_npm() {
  if ! has npm; then
    die "No binary was installed and npm is missing. Install Node.js 22 or later (https://nodejs.org), then run this again."
  fi
  prefix="$(dirname "$INSTALL_DIR")"
  pkg="riskbound"
  if [ "$VERSION" != latest ]; then pkg="riskbound@${VERSION#v}"; fi
  say "Installing $pkg with npm into $prefix"
  run_priv npm install --global --prefix "$prefix" --no-fund --no-audit "$pkg"
}

main() {
  parse_args "$@"
  if [ "$DRY_RUN" = 1 ]; then say "Dry run: nothing will be changed."; fi

  check_docker

  if [ "$FORCE_NPM" = 1 ] || ! install_binary; then
    install_npm
  fi

  case ":$PATH:" in
    *":$INSTALL_DIR:"*) ;;
    *)
      say ""
      say "$INSTALL_DIR is not on your PATH. Add it, for example:"
      say "  echo 'export PATH=\"$INSTALL_DIR:\$PATH\"' >> ~/.profile"
      ;;
  esac

  say ""
  say "Next, start Riskbound:"
  say "  riskbound init"
  say "  riskbound up"
}

main "$@"
