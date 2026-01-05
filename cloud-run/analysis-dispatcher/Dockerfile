# ================================================================
# ANALYSIS DISPATCHER - Cloud Tasks Dispatcher for Video Analysis
# ================================================================
# Lightweight Node.js service that creates Cloud Tasks for video
# analysis jobs. Does not require FFmpeg.
# ================================================================

FROM node:20-slim

WORKDIR /app

# Install dependencies (--omit=dev since no package-lock.json exists)
COPY package.json ./
RUN npm install --omit=dev

# Copy application code
COPY index.js ./

# Set environment
ENV NODE_ENV=production

# Expose port
EXPOSE 8080

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=5s --retries=3 \
  CMD curl -f http://localhost:8080/health || exit 1

# Run the service
CMD ["node", "index.js"]
