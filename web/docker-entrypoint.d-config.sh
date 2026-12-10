#!/bin/sh
# Writes runtime config for the SPA from container env (same image works for keycloak and dev auth).
set -eu
cat > /usr/share/nginx/html/config.js <<JS
window.__HAD_CONFIG__ = {
  apiUrl: "${API_URL:-http://localhost:8000}",
  oidcAuthority: "${OIDC_AUTHORITY:-http://localhost:8081/realms/had-connect}",
  authMode: "${AUTH_MODE:-keycloak}"
};
JS
