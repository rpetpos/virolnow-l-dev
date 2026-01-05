# Use Node.js with FFmpeg pre-installed
FROM node:20-slim

# Git SHA for deployment tracking
ARG GIT_SHA=unknown
ENV GIT_SHA=${GIT_SHA}

# Install FFmpeg
RUN apt-get update && apt-get install -y ffmpeg && rm -rf /var/lib/apt/lists/* \
    && /usr/bin/ffmpeg -version && echo "✅ FFmpeg verified at build time"

# Create app directory
WORKDIR /app

# Copy package files
COPY package*.json ./

# Install dependencies
RUN npm install --production

# Copy source code
COPY . .

# Expose port
EXPOSE 8080

# Start the server
CMD ["node", "index.js"]
