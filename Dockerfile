FROM node:18-alpine

# Create app directory
WORKDIR /app

# Copy package files
COPY package*.json ./

# Install dependencies
RUN npm install --production

# Copy application files
COPY . .

# Ensure config.json exists (use example as default if not present)
RUN if [ ! -f config.json ]; then cp config.json.example config.json; fi

# Run the extension
CMD ["node", "app.js"]
