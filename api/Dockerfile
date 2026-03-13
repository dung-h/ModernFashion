FROM node:22-alpine
RUN apk add --no-cache chromium nss freetype harfbuzz ttf-freefont ca-certificates
WORKDIR /app
COPY package.json ./
RUN npm install
COPY tsconfig.json ./
COPY prisma ./prisma
COPY src ./src
RUN npm run prisma:generate && npm run build
EXPOSE 8090
CMD ["sh", "-c", "npm run prisma:generate && npm run prisma:push && npm run start:tsx"]
