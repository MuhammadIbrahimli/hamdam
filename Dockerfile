# Playwright's image already has Node and Chromium with every system library
# it needs, so the sign-in browser works inside the container. Keep the tag
# in step with the playwright version in package.json.
FROM mcr.microsoft.com/playwright:v1.66.0-noble

RUN apt-get update && apt-get install -y --no-install-recommends tini python3 make g++ \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY tsconfig.json ./
COPY src ./src
COPY public ./public
COPY drizzle ./drizzle
COPY evals ./evals

ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 DATA_DIR=/data PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN mkdir -p /data && chown pwuser:pwuser /data
USER pwuser
VOLUME ["/data"]
EXPOSE 8080
ENTRYPOINT ["tini", "--"]
CMD ["npm", "start"]
