# Imagen de producción de la API (la usa Northflank; sirve para cualquier hosting con Docker).

# 1) Build: instala todo (incluye TypeScript) y compila a dist/.
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
# HUSKY=0: en el build no hay hooks de git.
RUN HUSKY=0 npm ci
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# 2) Runtime: solo dependencias de producción y el código compilado.
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/dist ./dist
# Sin root: el usuario "node" ya viene en la imagen.
USER node
EXPOSE 3000
CMD ["node", "dist/index.js"]
