# Build stage: compile TypeScript.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
# The rest of the context: src/, scripts/create-tenant.ts,
# scripts/seed-showcase.ts, the policy templates and, when the
# tree has it, ee/src under its commercial licence (see .dockerignore).
# ee/ is compiled in but loads only with a valid licence in RISKBOUND_LICENSE
# (docs/adr/0018, docs/adr/0020).
# Copying the whole context keeps this file working with ee/ deleted.
COPY . .
RUN npm run build
# One-off commands that run with this image, such as create-tenant and
# seed-showcase (see scripts/). Compiled with what they import from src/.
RUN npx tsc -p tsconfig.json --outDir cli --incremental false \
      --sourceMap false --declaration false
# ee/LICENSE travels with the compiled ee/ code. Empty without ee/.
RUN mkdir -p /out/ee && if [ -f ee/LICENSE ]; then cp ee/LICENSE /out/ee/; fi

# Production dependencies, installed in a stage of their own so the runtime
# stage needs no npm.
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Runtime stage: production dependencies and compiled output only.
FROM node:22-alpine
# Remove what the server never runs: npm, npx, corepack and yarn. They ship
# with the Node image and carry their own dependencies, which a scan of this
# image would report.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx \
       /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-*
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/cli ./cli
COPY drizzle ./drizzle
# The policy templates, read by cli/scripts/seed-showcase.js (docs/demo.md).
COPY --from=build /app/policies ./policies
COPY --from=build /out/ee ./ee
USER node
EXPOSE 8000
CMD ["node", "dist/src/main.js"]
