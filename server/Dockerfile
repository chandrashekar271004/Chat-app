FROM node:20-bookworm-slim AS dependencies

WORKDIR /app/server
COPY server/package.json ./
RUN npm install
COPY server/ ./

FROM dependencies AS test
RUN apt-get update && apt-get install -y --no-install-recommends libcurl4 && rm -rf /var/lib/apt/lists/*
CMD ["npm", "test"]

FROM dependencies AS runtime
RUN npm prune --omit=dev
EXPOSE 5050
CMD ["node", "src/index.js"]
