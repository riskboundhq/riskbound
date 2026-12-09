# The Riskbound dashboard (Next.js), for self-hosting and the server.
#
# Build with the dashboard folder as the context:
#   docker build -f dashboard/Dockerfile -t riskbound-dashboard dashboard
# The root .dockerignore excludes dashboard/, so the root cannot be the
# context. dashboard/Dockerfile.dockerignore keeps node_modules and .next out.
#
# The Enterprise pages live in ee/dashboard, outside this context. To build
# them in, run `node dashboard/scripts/ee-overlay.mjs` first: it copies them
# into dashboard/. Without that step the image is the Community dashboard.
# See docs/adr/0018.
#
# Runtime settings, all read on the server only (lib/env.ts):
#   RISKBOUND_API_URL          the API, for example http://api:8000
#   DASHBOARD_SESSION_SECRET  32 characters or more
#   DASHBOARD_URL             optional, this dashboard's own address, for SSO
# Nothing is baked in at build time, so one image serves every install.

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build && npm prune --omit=dev

# Runtime stage: the build output and production dependencies only.
FROM node:22-alpine
# Remove what the server never runs: npm, npx, corepack and yarn. They ship
# with the Node image and carry their own dependencies, which a scan of this
# image would report.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
       /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/next.config.ts ./next.config.ts
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/.next ./.next
COPY --from=build /app/public ./public
USER node
EXPOSE 3210
CMD ["node_modules/.bin/next", "start", "-p", "3210", "-H", "0.0.0.0"]
