# mcp/Dockerfile.dockerignore narrows that context to mcp/ and web/src.

FROM node:22-alpine AS build

WORKDIR /repo/mcp
COPY mcp/package.json mcp/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY mcp/ ./
COPY web/src /repo/web/src
RUN node build.mjs

FROM node:22-alpine

WORKDIR /app
COPY --from=build /repo/mcp/dist/server.mjs ./server.mjs
USER node
ENV HOST=0.0.0.0
EXPOSE 8090

ENTRYPOINT ["node", "--max-old-space-size=64", "server.mjs"]
