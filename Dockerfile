FROM node:24-bookworm-slim AS deps
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN npm install -g pnpm@11.25.0 --no-audit --no-fund && pnpm install --frozen-lockfile --ignore-scripts --prod

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production DB_PATH=/app/data/shop.sqlite
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY locales ./locales
COPY prompts ./prompts
COPY examples ./examples
COPY scripts ./scripts
COPY tests ./tests
RUN mkdir -p /app/data && chown node:node /app/data
USER node
RUN node --test
CMD ["node", "src/main.mjs"]
