# Temple backend - production image.
#
# Built ON the Oracle server (ARM), so no cross-compilation or image registry is
# needed. See deploy/deployment-plan.md and deploy/oracle/.

FROM node:24-alpine

WORKDIR /app
ENV NODE_ENV=production

# Dependencies first, so a code-only change reuses this layer.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server ./server

# Never run as root inside the container.
USER node

EXPOSE 3055

# /health does not touch the database, so a Supabase outage never gets this
# container restarted in a loop. /health/ready (used by the uptime monitor) does.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3055/health || exit 1

CMD ["node", "server/index.js"]
