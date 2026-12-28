# 22 is the newest Node with an image for 32-bit Raspberry Pi (arm/v7); 18 gets no security fixes any more
FROM node:22-alpine

# Create app directory
WORKDIR /app

# Copy package files
COPY package*.json ./
COPY ip-broadcast ./ip-broadcast

# Install dependencies
RUN npm install --production

# Copy application files
COPY . .

# Ensure config.json exists (use example as default if not present)
RUN if [ ! -f config.json ]; then cp config.json.example config.json; fi

# Run the extension
CMD ["node", "app.js"]
