# One image, three roles: `web` (Next.js + Socket.io), `worker`, and `migrate`.
FROM node:24-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS deps
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci

FROM deps AS build
COPY . .
# Placeholder so Better-Auth can be imported while Next collects page data.
RUN BETTER_AUTH_SECRET=build-time-placeholder-not-used-at-runtime npm run build

FROM base AS runner
ENV NODE_ENV=production
COPY --from=build --chown=node:node /app ./
USER node
EXPOSE 3000
CMD ["node_modules/.bin/tsx", "server.ts"]
