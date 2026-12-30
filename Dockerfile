FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY businesses ./businesses
ENV NODE_ENV=production DB_PATH=/data/bot.db
VOLUME /data
EXPOSE 3000
CMD ["node", "--experimental-strip-types", "--disable-warning=ExperimentalWarning", "src/main.ts"]
