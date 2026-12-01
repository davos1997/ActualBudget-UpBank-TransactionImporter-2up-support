FROM node:20.19.2

RUN apt-get update && apt-get install -y \
  python3 \
  make \
  g++ \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY BankAPICollect/package*.json ./

RUN npm install --build-from-source

COPY BankAPICollect/ ./

# Settings saved from the web UI, sync history and Actual's local cache live here.
ENV DATA_DIR=/data \
    WEB_PORT=8080
VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=60s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.WEB_PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(process.env.DISABLE_WEB_UI==='true'?0:1))"

CMD ["node", "update.js"]
