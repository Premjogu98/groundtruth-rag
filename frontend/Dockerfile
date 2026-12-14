FROM node:22-alpine
WORKDIR /app

# Install deps first so this layer is cached until package*.json changes.
COPY package.json package-lock.json ./
RUN npm ci --no-fund --no-audit

COPY . .
EXPOSE 5173
# Vite dev server with hot reload; docker-compose bind-mounts ./frontend over /app.
CMD ["npm", "run", "dev"]
