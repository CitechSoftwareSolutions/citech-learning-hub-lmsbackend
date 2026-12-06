# syntax=docker/dockerfile:1

# Prisma's schema engine needs OpenSSL on Alpine; the query engine itself is
# bypassed at runtime since the app connects through @prisma/adapter-pg.
FROM node:20-alpine AS base
WORKDIR /app
RUN apk add --no-cache openssl libc6-compat

FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

# Prisma Client's generated output (node_modules/.prisma) is produced here and
# copied into the slim runtime stage below, since it isn't installed by npm.
FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json prisma.config.js ./
COPY prisma ./prisma
RUN npx prisma generate

FROM base AS runtime
ENV NODE_ENV=production
# ffmpeg converts uploaded recordings into encrypted streaming (HLS)
RUN apk add --no-cache ffmpeg
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build /app/node_modules/@prisma/client ./node_modules/@prisma/client
COPY prisma.config.js ./
COPY prisma ./prisma
COPY src ./src
COPY scripts ./scripts
RUN chown -R node:node /app
USER node

EXPOSE 5000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT:-5000}/api/health || exit 1

CMD ["node", "src/server.js"]
