#!/usr/bin/env bash
#
# SupersellScanner - Supabase self-host installer for Raspberry Pi
#
# Runs ON the Raspberry Pi (Raspberry Pi OS 64-bit, Debian Bookworm or newer).
# - Checks you are on 64-bit ARM (arm64/aarch64)
# - Installs git / curl if missing
# - Runs the official Supabase self-host quick-start installer, which also
#   installs Docker Engine and generates all secrets/keys for you
#
# After it finishes, follow the prompts and then run:
#   cd ~/supabase-project && sh run.sh start
#   sh run.sh secrets

set -euo pipefail

PINK='\033[1;35m'
GREEN='\033[1;32m'
YELLOW='\033[1;33m'
RED='\033[1;31m'
NC='\033[0m'

info()  { printf "${GREEN}[supabase-pi]${NC} %s\n" "$*"; }
warn()  { printf "${YELLOW}[supabase-pi]${NC} %s\n" "$*"; }
err()   { printf "${RED}[supabase-pi]${NC} %s\n" "$*"; }
head()  { printf "\n${PINK}== %s ==${NC}\n" "$*"; }

# ---------------------------------------------------------------- arch check
head "1/3  Checking architecture"
ARCH="$(uname -m)"
info "Detected machine type: ${ARCH}"

if [ "$ARCH" = "aarch64" ] || [ "$ARCH" = "arm64" ]; then
  info "64-bit ARM detected - excellent, all Supabase images publish arm64 builds."
elif [ "$ARCH" = "armv7l" ] || [ "$ARCH" = "armv6l" ]; then
  err "You are running a 32-bit OS. Supabase self-host requires 64-bit."
  err "Flash a 64-bit image (https://www.raspberrypi.com/software/ -> Raspberry Pi OS (64-bit)) and retry."
  exit 1
else
  warn "Unexpected architecture '${ARCH}' - continuing but image pulls may fail."
fi

# ------------------------------------------------------------- prerequisites
head "2/3  Prerequisites (git, curl)"
if command -v curl >/dev/null 2>&1 && command -v git >/dev/null 2>&1; then
  info "git and curl already installed."
else
  info "Installing git and curl..."
  sudo apt-get update
  sudo apt-get install -y git curl
fi

# ------------------------------------------------------- official installer
head "3/3  Supabase quick-start installer"
if [ -d "$HOME/supabase-project" ]; then
  warn "'$HOME/supabase-project' already exists. Skipping the installer."
  warn "Re-run it (delete that folder first) only if you want a fresh install."
else
  info "Downloading and running the official Supabase self-host setup script."
  info "When prompted for URLs, use your Pi's LAN IP, e.g.:"
  info "  SUPABASE_PUBLIC_URL: http://$(hostname -I 2>/dev/null | awk '{print $1}'):8000"
  info "  API_EXTERNAL_URL:    http://$(hostname -I 2>/dev/null | awk '{print $1}'):8000/auth/v1"
  info "  SITE_URL:            http://$(hostname -I 2>/dev/null | awk '{print $1}')"
  info ""
  curl -fsSL https://supabase.link/setup.sh | sh
fi

# ------------------------------------------------------------- memory tip
head "Memory tip for the Pi 4 (4GB)"
warn "A 4GB Pi can run the full stack, but give the OS some breathing room:"
warn "  1. Make sure a swap file is enabled:  sudo nano /etc/dphys-swapfile"
warn "     (set CONF_SWAPSIZE=1024 on a 4GB Pi, then: sudo systemctl restart dphys-swapfile)"
warn "  2. You can trim docker-compose.yml later to skip Realtime/Storage/imgproxy/Functions"
warn "     (the scanner only needs Postgres, Auth and PostgREST) to free ~200-300MB."

# ------------------------------------------------------------ next steps
head "Next steps"
info "1. Back up the generated secrets now:"
info "     cd ~/supabase-project && sh run.sh secrets"
info "   (write down SUPABASE_PUBLIC_URL and SUPABASE_PUBLISHABLE_KEY - the app needs them)"
info "2. Start the stack:"
info "     cd ~/supabase-project"
info "     sh run.sh start"
info "   Wait until 'docker compose ps' shows everything healthy."
info "3. Check the dashboard:"
info "     open http://<pi-ip>:8000  (username/password from 'sh run.sh secrets')"
info "4. Create the app tables:"
info "     in the dashboard SQL Editor, paste the contents of pi/init.sql"
info "     (from this repo), then press Run."
info "5. Point the app at the Pi:"
info "     set App.js SUPABASE_URL = 'http://<pi-ip>:8000' and"
info "     SUPABASE_ANON_KEY to the SUPABASE_PUBLISHABLE_KEY value."
info ""
info "Full instructions: see pi/README.md in the SupersellScanner repo."

exit 0