# Multi-stage non-root Dockerfile for MediCore Next.js Web UI
FROM node:22-alpine AS builder
WORKDIR /app
COPY apps/web/package*.json ./
RUN npm install --no-audit --no-fund
COPY apps/web/ ./
ARG NEXT_PUBLIC_API_URL=http://localhost:4000/api/v1
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
RUN npm run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup -S medicore && adduser -S medicore -G medicore
COPY --from=builder --chown=medicore:medicore /app/.next/standalone ./
COPY --from=builder --chown=medicore:medicore /app/.next/static ./.next/static
USER medicore
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000 || exit 1
CMD ["node", "server.js"]
