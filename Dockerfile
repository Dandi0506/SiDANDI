# SiDANDI untuk Render (atau hosting Docker lain):
# Stage 1 (field-builder): build artifact statis SiDANDI Field dari immutable Git commit SHA.
# Stage 2 (runtime): Node + LibreOffice untuk Main Web, API, preview/unduh PDF, dan /field/* static hosting.

# ==============================================================================
# Stage 1: Immutable SiDANDI Field Builder
# ==============================================================================
FROM node:22-bookworm-slim AS field-builder

ARG FIELD_REPO_URL=https://github.com/Dandi0506/SiDANDI-Field.git
ARG FIELD_COMMIT_SHA=c06727586803fdff55c17e1ab00f96ac4cacb56c

# Install git and CA certificates only in the builder stage (never in final runtime).
RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /field-src

# Fail-fast: validate exact 40-char lowercase hex SHA (reject main/latest/branches/tags),
# fetch only the exact commit, detached checkout, verify HEAD, install via npm ci,
# build production PWA bundle, and verify required /field/* artifacts.
RUN set -eu; \
    case "$FIELD_COMMIT_SHA" in \
      [0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]) ;; \
      *) echo "ERROR: FIELD_COMMIT_SHA must be a 40-character lowercase hex commit SHA (got: $FIELD_COMMIT_SHA)" >&2; exit 1 ;; \
    esac; \
    git init .; \
    git remote add origin "$FIELD_REPO_URL"; \
    git fetch --depth 1 origin "$FIELD_COMMIT_SHA"; \
    git checkout --detach FETCH_HEAD; \
    ACTUAL_SHA="$(git rev-parse HEAD)"; \
    if [ "$ACTUAL_SHA" != "$FIELD_COMMIT_SHA" ]; then \
      echo "ERROR: Checked out SHA ($ACTUAL_SHA) does not match pinned FIELD_COMMIT_SHA ($FIELD_COMMIT_SHA)" >&2; \
      exit 1; \
    fi; \
    npm ci --no-audit --no-fund; \
    npm run build; \
    test -f /field-src/dist/index.html; \
    test -f /field-src/dist/sw.js; \
    test -f /field-src/dist/manifest.webmanifest; \
    test -f /field-src/dist/offline.html; \
    test -d /field-src/dist/assets; \
    test -n "$(find /field-src/dist/assets -maxdepth 1 -name '*.js' -print -quit)"; \
    test -n "$(find /field-src/dist/assets -maxdepth 1 -name '*.css' -print -quit)"; \
    if ! grep -Eq "const CACHE_VERSION = 'sidandi-field-[0-9a-f]{12}';" /field-src/dist/sw.js; then \
      echo "ERROR: Service worker CACHE_VERSION was not injected by build" >&2; \
      exit 1; \
    fi; \
    if grep -Eq 'localhost|127\.0\.0\.1' /field-src/dist/index.html /field-src/dist/assets/*.js; then \
      echo "ERROR: Found forbidden localhost/127.0.0.1 reference in Field production bundle" >&2; \
      exit 1; \
    fi

# ==============================================================================
# Stage 2: Main Application Runtime (Web + API + /field/* Static Hosting)
# ==============================================================================
FROM node:22-bookworm-slim AS runtime

# LibreOffice Writer mengubah DOCX -> PDF. Font di bawah kompatibel secara metrik dengan
# Times New Roman, Arial, Calibri, Aptos, Cambria, Bookman, Century Gothic, Palatino, dan Garamond
# sehingga tata letak PDF di Linux mendekati hasil Microsoft Word.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      libreoffice-writer fontconfig ca-certificates \
      fonts-liberation fonts-dejavu-core fonts-crosextra-carlito fonts-crosextra-caladea \
      fonts-croscore fonts-urw-base35 fonts-texgyre fonts-ebgaramond \
 && rm -rf /var/lib/apt/lists/*

COPY docker/fonts-local.conf /etc/fonts/local.conf
RUN fc-cache -f

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
RUN npm run build && npm prune --omit=dev \
 && rm -rf /app/src /app/tests /app/docs /app/.agents /app/scripts /app/tsconfig*.json /app/vite.config.ts /app/eslint.config.js /app/index.html

# Copy only the built static Field PWA bundle into /app/dist/field (never Field source or node_modules).
COPY --from=field-builder /field-src/dist /app/dist/field

# Fail-fast verification of both Main and Field production artifacts + runtime cleanliness + ownership.
RUN set -eu; \
    test -f /app/dist/index.html; \
    test -f /app/dist/field/index.html; \
    test -f /app/dist/field/sw.js; \
    test -f /app/dist/field/manifest.webmanifest; \
    test -f /app/dist/field/offline.html; \
    if command -v git >/dev/null 2>&1; then \
      echo "ERROR: git must not be installed in final runtime image" >&2; \
      exit 1; \
    fi; \
    test ! -e /field-src; \
    test ! -e /app/src; \
    test ! -e /app/tests; \
    test ! -e /app/docs; \
    test ! -e /app/.agents; \
    chown -R node:node /app

ENV NODE_ENV=production \
    TRUST_PROXY=1 \
    HOME=/tmp
# Render menyuntikkan PORT (biasanya 10000); server membacanya otomatis.
EXPOSE 10000
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "preview-server.mjs"]
