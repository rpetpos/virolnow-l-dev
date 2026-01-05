# Custom subtitle renderer using Playwright for pixel-perfect WYSIWYG export
FROM node:20-slim

# Git SHA for deployment tracking
ARG GIT_SHA=unknown
ENV GIT_SHA=${GIT_SHA}

# Install dependencies for Playwright and FFmpeg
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
    --no-install-recommends \
    && rm -rf /var/lib/apt/lists/* \
    && /usr/bin/ffmpeg -version && echo "✅ FFmpeg verified at build time"

WORKDIR /app

# Copy package files
COPY package.json ./

# Install Node dependencies
RUN npm install

# Install Playwright browsers
RUN npx playwright install chromium

# Copy application code
COPY . .

# Set environment variables
ENV NODE_ENV=production
ENV PORT=8080

EXPOSE 8080

CMD ["node", "index.js"]
