FROM node:22-alpine
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev && rm -rf /root/.npm /tmp/*
COPY . .
ENV NODE_ENV=production
USER node
EXPOSE 8080
CMD ["node", "index.js"]
