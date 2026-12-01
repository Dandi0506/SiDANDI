# SiDANDI untuk Render (atau hosting Docker lain): Node + LibreOffice untuk preview/unduh PDF.
FROM node:22-bookworm-slim

# LibreOffice Writer mengubah DOCX -> PDF. Font di bawah kompatibel dengan Times New Roman,
# Arial, Calibri, dan Cambria sehingga tata letak PDF mendekati hasil Microsoft Word.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      libreoffice-writer fontconfig ca-certificates \
      fonts-liberation fonts-dejavu-core fonts-crosextra-carlito fonts-crosextra-caladea \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
RUN npm run build && npm prune --omit=dev && chown -R node:node /app

ENV NODE_ENV=production \
    TRUST_PROXY=1 \
    HOME=/tmp
# Render menyuntikkan PORT (biasanya 10000); server membacanya otomatis.
EXPOSE 10000
USER node
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "preview-server.mjs"]
