FROM node:26-bookworm-slim
WORKDIR /app
COPY package.json app.js server.mjs mcp.mjs runtime.mjs LICENSE-LUCIDE ./
COPY src ./src
COPY public ./public
RUN mkdir -p /app/data && chown node:node /app/data
USER node
ENV ADHUB_HOST=0.0.0.0 ADHUB_PORT=8787
EXPOSE 8787
CMD ["node","server.mjs"]
