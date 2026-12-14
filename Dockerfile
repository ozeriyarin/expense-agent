# Cloud Run image (spec v6-deploy D12): Node 22 slim, tsc build, no dev dependencies, non-root.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json tsconfig.app.json ./
COPY src ./src
COPY web ./web
RUN npm run build

FROM node:22-slim
ENV NODE_ENV=production TRACE_SINK=stdout
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
USER node
# Cloud Run sets PORT (8080 by default).
EXPOSE 8080
CMD ["node", "dist/cli/cloud.js"]
