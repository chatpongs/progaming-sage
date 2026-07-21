# ---- build stage ----
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# ---- runtime stage ----
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
# Production deps only. @github/copilot-sdk bundles the Copilot CLI (installed via its postinstall).
RUN apk add --no-cache curl && npm ci --omit=dev
COPY --from=build /app/dist ./dist
COPY skills ./skills
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s \
  CMD curl -fsS http://localhost:3000/healthz || exit 1
CMD ["node", "dist/index.js"]
