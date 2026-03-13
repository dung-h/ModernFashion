FROM alpine:3.21

RUN apk add --no-cache \
    bash \
    ca-certificates \
    chromium \
    dbus \
    fluxbox \
    freetype \
    harfbuzz \
    nginx \
    novnc \
    nss \
    ttf-freefont \
    websockify \
    x11vnc \
    xvfb

COPY nginx.conf /etc/nginx/nginx.conf
COPY start-gemini-browser.sh /usr/local/bin/start-gemini-browser.sh
RUN chmod +x /usr/local/bin/start-gemini-browser.sh \
    && mkdir -p /profile /tmp/gemini-browser

EXPOSE 3000 9222

CMD ["/usr/local/bin/start-gemini-browser.sh"]
