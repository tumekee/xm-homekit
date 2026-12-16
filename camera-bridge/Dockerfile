ARG BUILD_FROM
FROM $BUILD_FROM

RUN apk add --no-cache nodejs npm ffmpeg

WORKDIR /app
COPY app/package.json app/package-lock.json ./
RUN npm ci --omit=dev
COPY app/ ./

COPY run.sh /run.sh
RUN chmod a+x /run.sh

CMD ["/run.sh"]
