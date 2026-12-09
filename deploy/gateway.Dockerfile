# The Riskbound MCP gateway (gateway/) in HTTP mode, for the server.
#
# Build from the repository root, because the gateway depends on the SDK in
# sdk/ through a file: link:
#   docker build -f deploy/gateway.Dockerfile -t riskbound-gateway .
# BuildKit reads deploy/gateway.Dockerfile.dockerignore instead of the
# root .dockerignore, which excludes sdk/ and gateway/.
#
# The config is read from /config/gateway.json, which the deploy compose file
# mounts read-only. It holds key hashes, not keys. See docs/deployment.md.

# Build stage: the SDK first, then the gateway against it.
FROM node:22-alpine AS build
WORKDIR /app
COPY sdk/package.json sdk/package-lock.json sdk/tsconfig.json sdk/tsconfig.build.json ./sdk/
RUN cd sdk && npm ci
COPY sdk/src ./sdk/src
RUN cd sdk && npm run build

COPY gateway/package.json gateway/package-lock.json gateway/tsconfig.json gateway/tsconfig.build.json ./gateway/
RUN cd gateway && npm ci
COPY gateway/src ./gateway/src
RUN cd gateway && npm run build && npm prune --omit=dev

# Runtime stage: compiled output and production dependencies only. The SDK
# keeps its place next to the gateway, so the file: link still resolves.
FROM node:22-alpine
# npm stays in this image and no other, because a tool server can be started
# with `npx -y <package>` (docs/deployment.md). It is brought up to date,
# since the copy that ships with the Node image lags behind fixes to npm's
# own dependencies. corepack and yarn are not used and go.
RUN npm install -g npm@11 \
  && npm cache clean --force \
  && rm -rf /usr/local/lib/node_modules/corepack /usr/local/bin/corepack \
       /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* /root/.npm
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/sdk/package.json ./sdk/package.json
COPY --from=build /app/sdk/dist ./sdk/dist
COPY --from=build /app/gateway/package.json ./gateway/package.json
COPY --from=build /app/gateway/dist ./gateway/dist
COPY --from=build /app/gateway/node_modules ./gateway/node_modules
WORKDIR /app/gateway
USER node
EXPOSE 8310
CMD ["node", "dist/main.js", "--config", "/config/gateway.json"]
