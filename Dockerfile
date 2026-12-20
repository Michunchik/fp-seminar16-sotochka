# Сборка ведётся из каталога apps/api (context: ./apps/api).
# Монорепо на npm с отдельной установкой в каждом приложении, поэтому
# workspace-хойстинг не нужен — package.json приложения самодостаточен.
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx nest build

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
# Ревизия вшивается в образ на сборке: по ней видно, какой коммит реально
# крутится на проде, а не какой лежит в git-клоне рядом.
ARG GIT_REVISION=unknown
ENV APP_REVISION=$GIT_REVISION
# только прод-зависимости: бандла нет, dist подтягивает их из node_modules
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=build /app/dist ./dist

# Каталог загрузок создаём в образе и отдаём пользователю node: Docker
# переносит владельца из образа в новый именованный том при первом монтировании.
# Без этого том создаётся root-овым, а процесс под node получает EACCES.
RUN mkdir -p /data/uploads /data/chat /data/boards && chown -R node:node /data/uploads /data/chat /data/boards
VOLUME /data/uploads
# Вложения чата — отдельный том, который nginx не монтирует: отдаются только
# через API после проверки, что человек участник диалога.
VOLUME /data/chat
# Файлы интерактивных досок: тоже только через API, только участникам доски.
VOLUME /data/boards

EXPOSE 4000
USER node
CMD ["node", "dist/main.js"]
