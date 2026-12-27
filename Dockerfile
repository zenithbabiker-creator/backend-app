# App-Agri-tech Central Backend — Self-Hosted Production Container
# Zero Google Cloud and zero Firebase dependencies.

FROM node:22-alpine AS base
WORKDIR /app

# Install dependencies without dev tooling noise where possible (tsx retained until JS emit step is configured)
COPY package.json bun.lock* ./
RUN npm install --no-audit --no-fund

FROM base AS runtime
ENV NODE_ENV=production
ENV PORT=3000

# Create unprivileged runtime user
RUN addgroup -S agritech && adduser -S agritech -G agritech

COPY --chown=agritech:agritech server ./server
COPY --chown=agritech:agritech db ./db
COPY --chown=agritech:agritech tsconfig.backend.json ./

USER agritech
EXPOSE 3000

# Liveness check (use /ready for traffic gating once PostgreSQL + S3 adapters are wired)
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT}/health >/dev/null || exit 1

CMD ["npx", "tsx", "server/index.ts"]
