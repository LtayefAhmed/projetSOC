# Build context: repository root  ->  docker build -f services/ward-command/Dockerfile .
FROM node:22-alpine AS deps
WORKDIR /app
COPY services/ward-command/package.json services/ward-command/package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM deps AS test
COPY services/ward-command/ ./
COPY contracts /contracts
ENV GRAPHQL_SDL=/contracts/graphql/schema.graphql
RUN npx vitest run

FROM deps AS build
COPY services/ward-command/ ./
RUN npx tsc -p tsconfig.json

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY services/ward-command/package.json services/ward-command/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY services/ward-command/migrations ./migrations
COPY contracts /contracts
USER node
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --retries=5 CMD wget -qO- http://127.0.0.1:4000/health || exit 1
CMD ["node", "dist/index.js"]
