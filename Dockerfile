FROM oven/bun:1.5.0-alpine AS build

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile && bun pm trust --all

COPY . .
RUN bun run build

FROM node:24-alpine AS runtime

ENV NODE_ENV=production
WORKDIR /app

COPY package.json bun.lock ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server ./server
COPY --from=build /app/shared ./shared
COPY --from=build /app/server.ts ./server.ts
COPY --from=build /app/dist ./dist

USER node

EXPOSE 3000

CMD ["node", "server.ts"]
