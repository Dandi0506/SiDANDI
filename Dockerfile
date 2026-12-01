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

# package-lock.json ada di .gitignore proyek ini, jadi pakai "npm install" (bukan "npm ci").
COPY package.json ./
COPY package-lock.jso[n] ./
RUN npm install --no-audit --no-fund

COPY . .
RUN npm run build && npm prune --omit=dev

# --- PERBAIKAN: pastikan HOME writable agar LibreOffice tidak hang ---
ENV NODE_ENV=production \
    TRUST_PROXY=1 \
    HOME=/tmp

# Render menyuntikkan PORT (biasanya 10000); server membacanya otomatis.
EXPOSE 10000

# --- PERBAIKAN: jalankan Node dengan opsi agar rejection tak tertangani tidak langsung mematikan proses ---
CMD ["node", "--unhandled-rejections=warn", "preview-server.mjs"]