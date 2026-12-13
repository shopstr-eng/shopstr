FROM node:22-alpine AS builder

WORKDIR /app

# Install dependencies first (layer cache)
COPY package.json package-lock.json .npmrc ./
COPY packages/minimatch-compat/ packages/minimatch-compat/
COPY packages/deepmerge-safe/ packages/deepmerge-safe/
RUN npm ci --prefer-offline --no-audit --no-fund

# Build the app
COPY . .

# Next.js writes NEXT_PUBLIC_* values into the bundle during the build, so pass
# the ones you need with --build-arg. They are readable in the browser: never
# use one for a secret.
ARG NEXT_PUBLIC_ARBITER_NOSTR_PUBKEY
ARG NEXT_PUBLIC_ARBITER_PUBKEY
ARG NEXT_PUBLIC_BASE_URL
ARG NEXT_PUBLIC_DONATION_NOSTR_PUBKEY
ARG NEXT_PUBLIC_HODL_ALLOW_SHIPPING
ARG NEXT_PUBLIC_HODL_ESCROW_ENABLED
ARG NEXT_PUBLIC_P2PK_ESCROW_ALLOWED_MINTS
ARG NEXT_PUBLIC_P2PK_ESCROW_ENABLED
ARG NEXT_PUBLIC_P2PK_ESCROW_MAX_SATS
ARG NEXT_PUBLIC_P2PK_ESCROW_TEST_LOCKTIME_SECONDS

RUN npm run build \
    && cp -r .next/static .next/standalone/.next/static \
    && cp -r public .next/standalone/public

FROM node:22-alpine AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

RUN addgroup --system --gid 1001 nodejs \
    && adduser --system --uid 1001 nextjs

# Copy only the standalone output + static assets + public
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone/public ./public

USER nextjs

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://127.0.0.1:3000/api/health || exit 1

CMD ["node", "server.js"]
