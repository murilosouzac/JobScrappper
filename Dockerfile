# syntax=docker/dockerfile:1

# ---------------------------------------------------------------------------
# 1. Build da aplicação TypeScript
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS builder
WORKDIR /app

# Ferramentas necessárias caso o better-sqlite3 precise ser compilado do zero.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# ---------------------------------------------------------------------------
# 2. Dependências de produção (compiladas neste estágio e depois copiadas)
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS prod-deps
WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# ---------------------------------------------------------------------------
# 3. Navegador Playwright + dependências de sistema (Chromium headless/headful)
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS playwright-browsers
WORKDIR /app

ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=0

COPY --from=prod-deps /app/node_modules ./node_modules
COPY package.json package-lock.json ./

# Baixa apenas o navegador; as bibliotecas de sistema são instaladas no
# estágio final (runner), que é quem realmente executa o Chromium.
RUN npx playwright install chromium \
  && rm -rf /root/.npm

# ---------------------------------------------------------------------------
# 4. Imagem final enxuta: sem compilador, sem devDependencies, usuário node
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS runner
WORKDIR /app

ENV NODE_ENV=production \
    DATABASE_PATH=/app/data/jobwatcher.sqlite \
    DIAGNOSTICS_DIR=/app/data/diagnostics \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    PLAYWRIGHT_HEADLESS=true

COPY --from=playwright-browsers --chown=node:node /ms-playwright /ms-playwright
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./

# Bibliotecas de sistema exigidas pelo Chromium (X11, NSS, GBM, ATK etc.).
RUN ./node_modules/.bin/playwright install-deps chromium \
  && rm -rf /var/lib/apt/lists/* /root/.npm

RUN mkdir -p /app/data/diagnostics && chown -R node:node /app/data

USER node

# O JobWatcher é um worker: não expõe porta; consulta a página pública de
# carreiras e envia notificações ao Telegram.
STOPSIGNAL SIGTERM
CMD ["node", "dist/index.js"]
