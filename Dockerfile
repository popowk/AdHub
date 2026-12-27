FROM node:26-bookworm-slim
ARG ADHUB_REVISION
LABEL org.opencontainers.image.title="AdHub" \
      org.opencontainers.image.source="https://github.com/popowk/AdHub" \
      org.opencontainers.image.revision="${ADHUB_REVISION}"
WORKDIR /app
COPY package.json app.js server.mjs mcp.mjs runtime.mjs LICENSE-LUCIDE ./
COPY src ./src
COPY public ./public
RUN install -d -m 0700 -o node -g node /app/data
ENV NODE_ENV=production ADHUB_HOST=0.0.0.0 ADHUB_PORT=8787 ADHUB_DATA_DIR=/app/data \
    ADHUB_CONTAINER=1 ADHUB_REVISION="${ADHUB_REVISION}"
VOLUME ["/app/data"]
USER node
EXPOSE 8787
HEALTHCHECK --interval=20s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node","-e","fetch('http://127.0.0.1:'+process.env.ADHUB_PORT+'/healthz',{signal:AbortSignal.timeout(3500)}).then(async r=>{if(!r.ok||(await r.json()).ok!==true)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node","server.mjs"]
