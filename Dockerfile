FROM oven/bun:1-slim AS deps
WORKDIR /srv/shared-agent-brain
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

FROM oven/bun:1-slim
ENV NODE_ENV=production \
    DB_PATH=/app/brain.db \
    LOG_LEVEL=info
WORKDIR /srv/shared-agent-brain
COPY --from=deps /srv/shared-agent-brain/node_modules ./node_modules
COPY package.json bun.lock ./
COPY src ./src
RUN mkdir -p /app && chown -R bun:bun /app /srv/shared-agent-brain
USER bun
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then((response)=>process.exit(response.ok?0:1)).catch(()=>process.exit(1))"
CMD ["bun", "run", "src/index.ts"]
