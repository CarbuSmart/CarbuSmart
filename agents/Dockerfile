# Serveur Mastra CarbuSmart — construit SANS Studio (jamais exposé publiquement)
FROM node:22-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npx mastra build && rm -rf .mastra/output/studio

FROM node:22-slim
ENV NODE_ENV=production PORT=4111 MASTRA_TELEMETRY_DISABLED=1
WORKDIR /app
COPY --from=build /app/.mastra/output ./
USER node
EXPOSE 4111
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://localhost:4111/carbusmart/sante').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "index.mjs"]
