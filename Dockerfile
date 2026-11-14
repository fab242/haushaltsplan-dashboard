FROM node:24-bookworm-slim

LABEL net.unraid.docker.webui="http://[IP]:[PORT:7777]/" \
      net.unraid.docker.icon="http://[IP]:[PORT:7777]/dashboard/unraid-icon.png"
LABEL org.opencontainers.image.source="https://github.com/fab242/haushaltsplan-dashboard"

WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends tesseract-ocr tesseract-ocr-deu imagemagick libheif-examples poppler-utils wget \
  && rm -rf /var/lib/apt/lists/*

COPY docker-server.mjs ./
COPY database.mjs ./
COPY postgres-database.mjs ./
COPY receipt-ocr.mjs ./
COPY gmail-invoices.mjs ./
COPY enable-banking.mjs ./
COPY bank-reconciliation.mjs ./
COPY fixed-cost-schedule.mjs ./
COPY loan-bank-match.mjs ./
COPY bank-account-sync.mjs ./
COPY package.json ./
COPY package-lock.json ./
COPY public/dashboard ./public/dashboard

RUN npm ci --omit=dev --no-audit --no-fund \
  && npm cache clean --force \
  && mkdir -p /app/data

ENV PORT=7777 \
    HOST=0.0.0.0 \
    SQLITE_DATABASE_FILE=/app/data/household.sqlite \
    LEGACY_JSON_FILE=/app/data/household.json

EXPOSE 7777
VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:7777/api/health >/dev/null || exit 1

CMD ["node", "docker-server.mjs"]
