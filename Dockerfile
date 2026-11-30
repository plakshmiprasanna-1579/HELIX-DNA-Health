
# Build Stage
FROM node:20-alpine AS builder

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

# Production Stage
FROM node:20-alpine AS production

WORKDIR /app

# Create non-root user
RUN addgroup -g 1001 -S helix && adduser -u 1001 -S helix -G helix

COPY --from=builder /app/node_modules ./node_modules
COPY --chown=helix:helix . .

# Give helix permission to create and update database and uploads
RUN mkdir -p /app/uploads && chown helix:helix /app /app/uploads

USER helix

EXPOSE 5000

HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
  CMD node -e "require('http').get('http://localhost:5000/health', r => process.exit(r.statusCode === 200 ? 0 : 1))"

CMD ["node", "server.js"]
