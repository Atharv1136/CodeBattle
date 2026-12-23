# Multi-stage Dockerfile for Code Battle (Node 22 + isolated-vm native build + client SPA)
FROM node:22-bookworm-slim AS builder

# Native toolchain required to compile isolated-vm and argon2
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy workspace manifests first for layer caching
COPY package.json tsconfig.base.json ./
COPY shared/package.json ./shared/
COPY server/package.json ./server/
COPY client/package.json ./client/

RUN npm install --no-audit --no-fund

# Copy source code and schema
COPY shared ./shared
COPY server ./server
COPY client ./client
COPY db ./db

# Build shared -> server -> client
RUN npm run build

FROM node:22-bookworm-slim AS runner

RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV PORT=3001

WORKDIR /app

# Copy built artifacts and production dependencies
COPY --from=builder /app/package.json ./
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/shared/package.json ./shared/
COPY --from=builder /app/shared/dist ./shared/dist
COPY --from=builder /app/server/package.json ./server/
COPY --from=builder /app/server/dist ./server/dist
COPY --from=builder /app/server/node_modules ./server/node_modules
COPY --from=builder /app/client/dist ./client/dist
COPY --from=builder /app/db ./db

# Create non-root user and drop privileges
RUN groupadd -r codebattle && useradd -r -g codebattle -d /app -s /sbin/nologin codebattle \
  && chown -R codebattle:codebattle /app

USER codebattle

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3001) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# isolated-vm works reliably with --no-node-snapshot on Node 22; grader child also receives it.
CMD ["node", "--no-node-snapshot", "server/dist/index.js"]
