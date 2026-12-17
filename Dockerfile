FROM node:22-bookworm-slim
ENV NODE_ENV=production

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev

COPY server ./server
COPY db ./db
COPY public ./public

RUN chown -R node:node /app
USER node

EXPOSE 8080
CMD ["node", "server/index.js"]
