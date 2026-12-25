FROM node:22-slim

# Prisma needs OpenSSL
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npx prisma generate --config prisma7.config.ts

EXPOSE 3000

# Apply database migrations, then start the API
CMD ["sh", "-c", "npx prisma migrate deploy --config prisma7.config.ts && exec node server.js"]
