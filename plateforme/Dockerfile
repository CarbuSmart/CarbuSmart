# Plateforme CarbuSmart : interface React (build statique) servie par l'API NestJS, même domaine.
FROM node:22-slim AS web
WORKDIR /web
COPY web/package*.json ./
RUN npm ci
COPY web/ ./
RUN npm test && npm run build

FROM node:22-slim AS api
WORKDIR /api
COPY api/package*.json ./
RUN npm ci
COPY api/tsconfig.json ./
COPY api/src ./src
COPY api/test ./test
RUN npx tsc -p tsconfig.json && npm prune --omit=dev

FROM node:22-slim
ENV NODE_ENV=production PORT=3000 WEB_DIST=/app/web
WORKDIR /app
COPY --from=api /api/node_modules ./node_modules
COPY --from=api /api/dist/src ./dist/src
COPY --from=web /web/dist ./web
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://localhost:3000/api/sante').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/src/main.js"]
