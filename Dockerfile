FROM python:3.12-alpine

WORKDIR /app

COPY requirements.txt /app/requirements.txt

RUN apk add --no-cache su-exec \
    && pip install --no-cache-dir -r requirements.txt

COPY server.py config.yaml links.yaml /app/
COPY public /app/public
COPY docker/entrypoint.sh /entrypoint.sh

RUN chmod +x /entrypoint.sh \
    && mkdir -p /config

ENV WEBMENU_HOST=0.0.0.0 \
    WEBMENU_PORT=8080 \
    WEBMENU_CONFIG_DIR=/config \
    WEBMENU_CACHE_DIR=/config/.cache/favicons \
    PYTHONUNBUFFERED=1

EXPOSE 8080
VOLUME ["/config"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/api/config', timeout=3)"

ENTRYPOINT ["/entrypoint.sh"]
