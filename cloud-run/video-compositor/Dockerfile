# Custom Video Compositor
# Full pipeline: base video + subtitle overlay + voiceover composition
FROM node:20-slim

# Build cache buster - change this to force rebuild
ARG BUILD_DATE=unknown
ENV BUILD_DATE=${BUILD_DATE}

# Git SHA for deployment tracking
ARG GIT_SHA=unknown
ENV GIT_SHA=${GIT_SHA}

# Install system dependencies for Playwright and FFmpeg
RUN apt-get update && apt-get install -y \
    wget \
    gnupg \
    ca-certificates \
    fonts-liberation \
    fonts-freefont-ttf \
    fonts-dejavu-core \
    libasound2 \
    libatk-bridge2.0-0 \
    libatk1.0-0 \
    libcups2 \
    libdbus-1-3 \
    libdrm2 \
    libgbm1 \
    libgtk-3-0 \
    libnspr4 \
    libnss3 \
    libx11-xcb1 \
    libxcomposite1 \
    libxdamage1 \
    libxfixes3 \
    libxrandr2 \
    xdg-utils \
    ffmpeg \
    libxshmfence1 \
    libglu1 \
    --no-install-recommends \
    && rm -rf /var/lib/apt/lists/* \
    && /usr/bin/ffmpeg -version && echo "✅ FFmpeg verified at build time"

WORKDIR /app

# Copy package files
COPY package.json ./

# Install Node dependencies
RUN npm install

# Install Playwright with system deps
ENV PLAYWRIGHT_BROWSERS_PATH=/app/.cache/ms-playwright
RUN npx playwright install chromium --with-deps

# Copy application code
COPY . .

# Set environment variables
ENV NODE_ENV=production
ENV PORT=8080

EXPOSE 8080

CMD ["node", "index.js"]
