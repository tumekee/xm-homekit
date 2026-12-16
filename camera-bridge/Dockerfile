# Home Assistant's build system no longer supplies a base image, so it is named here.
FROM ghcr.io/home-assistant/base:latest

RUN apk add --no-cache nodejs npm ffmpeg

WORKDIR /app
COPY app/package.json app/package-lock.json ./
RUN npm ci --omit=dev
COPY app/ ./

COPY run.sh /run.sh
RUN chmod a+x /run.sh

CMD ["/run.sh"]
