#!/bin/bash
# Production build: install deps only. Secrets (incl. admin password) live
# server-side as environment variables and are never baked into the client.
set -euo pipefail
npm ci --omit=dev
# Ensure the public client config placeholder exists for local/static fallback.
# The running server serves Restro/config.js as-is; GOOGLE_CLIENT_ID is
# fetched at runtime from GET /api/config, so no secrets are generated here.
if [ ! -f Restro/config.js ]; then
  cat > Restro/config.js << 'EOF'
window.CONFIG = { GOOGLE_CLIENT_ID: '' };
EOF
fi
echo "Build OK."
