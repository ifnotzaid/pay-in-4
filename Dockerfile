FROM node:22-alpine AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY web ./web
# The page previews a plan with the same rules the server uses.
COPY src ./src
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY --from=web /app/dist ./dist
USER node
EXPOSE 3000
CMD ["node", "--experimental-strip-types", "src/main.ts"]
