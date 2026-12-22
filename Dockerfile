FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build -w web
ENV NODE_ENV=production PORT=4000
EXPOSE 4000
CMD ["npx", "-w", "server", "tsx", "src/index.ts"]
