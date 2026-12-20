# Multi-stage non-root Dockerfile for MediCore Express API
FROM node:22-alpine AS builder
WORKDIR /app
COPY apps/api/package*.json ./
RUN npm install --no-audit --no-fund
COPY apps/api/tsconfig.json ./
COPY apps/api/src ./src
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup -S medicore && adduser -S medicore -G medicore
COPY --from=builder /app/package*.json ./
RUN npm install --no-audit --no-fund --omit=dev && npm cache clean --force
COPY --from=builder /app/dist ./dist
COPY prompts ./prompts
USER medicore
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4000/health/live || exit 1
CMD ["node", "dist/server.js"]
