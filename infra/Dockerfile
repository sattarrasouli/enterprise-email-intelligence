# Builds the three services. From the repository root:
#   docker build -f infra/Dockerfile --target worker .
FROM node:24-slim AS build
ENV CI=1 NEXT_TELEMETRY_DISABLED=1 TURBO_TELEMETRY_DISABLED=1
WORKDIR /src
RUN npm install --global pnpm@12.9.1
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
RUN pnpm fetch
COPY . .
# The browser only talks to `web`, which passes /api on to this address in the internal network.
ENV API_URL=http://api:4000
RUN pnpm install --frozen-lockfile --offline && pnpm build
RUN pnpm --filter @eei/worker deploy --prod --legacy /out/worker \
 && pnpm --filter @eei/api deploy --prod --legacy /out/api

FROM node:24-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app

FROM runtime AS worker
COPY --from=build /out/worker ./
# The language model that finds names is downloaded into this volume at the first start.
RUN mkdir /models && chown node:node /models
ENV EEI_MODEL_CACHE=/models
VOLUME /models
USER node
CMD ["node", "dist/main.js"]

FROM runtime AS api
COPY --from=build /out/api ./
ENV API_HOST=0.0.0.0 API_PORT=4000
USER node
EXPOSE 4000
CMD ["node", "dist/main.js"]

FROM runtime AS web
COPY --from=build /src/apps/web/.next/standalone ./
ENV HOSTNAME=0.0.0.0 PORT=3000
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
