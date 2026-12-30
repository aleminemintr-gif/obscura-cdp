FROM node:22-bookworm-slim

# A browser is the point of this image, so one is installed. Swap the binary
# with BROWSER_BIN if you would rather mount Obscura.
RUN apt-get update \
 && apt-get install -y --no-install-recommends chromium ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json ./
COPY src ./src
COPY bin ./bin
COPY docs ./docs
COPY README.md LICENSE ./

RUN useradd --system --create-home --home-dir /app app && chown -R app:app /app
USER app

ENV BROWSER_BIN=chromium \
    BROWSER_ARGS="--no-sandbox --disable-dev-shm-usage" \
    HOST=0.0.0.0 \
    PORT=9300

EXPOSE 9300
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||9300)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["node", "bin/sidecar.js"]
