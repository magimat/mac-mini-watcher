FROM node:20-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY watch.mjs run.sh ./
RUN chmod +x run.sh

ENV CHECK_INTERVAL=300
ENV STATE_FILE=/data/state.json
ENV HEARTBEAT_FILE=/data/.heartbeat

VOLUME ["/data"]

CMD ["./run.sh"]
