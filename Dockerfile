FROM node:22-alpine
# ffmpeg lets the Preview app play any video or audio format. LibreOffice (large) adds high-quality
# previews of Office documents: build with --build-arg WITH_OFFICE=true to include it.
# Calibre lets the eBook Reader open AZW3, Word, RTF, ODT and LIT books (converted to EPUB). It's
# included unless you build with --build-arg WITH_CALIBRE=false (it adds a few hundred MB). Where
# Alpine has no Calibre package for the platform, the image is built without it and says so.
# cifs-utils, nfs-utils, sshfs and davfs2 connect network shares in Files (SMB, NFS, SFTP, WebDAV);
# rclone and fuse3 connect cloud storage (Google Drive, OneDrive, iCloud Drive, Dropbox…).
# The container also needs permission to mount them (see docker-compose.yml).
# Kindle Comic Converter (KCC, ISC licence) lets Book Manager convert comics and manga. It's installed into
# /opt/kcc unless you build with --build-arg WITH_KCC=false; if it can't be installed, the image says so
# and Book Manager still converts other eBooks with Calibre.
ARG WITH_OFFICE=false
ARG WITH_CALIBRE=true
ARG WITH_KCC=true
ARG KCC_VERSION=v13.0.4
RUN apk add --no-cache ffmpeg 7zip cifs-utils nfs-utils sshfs rclone fuse3 \
 && (apk add --no-cache davfs2 || echo "WARNING: davfs2 isn't available; WebDAV shares can't be connected." >&2) \
 && if [ "$WITH_OFFICE" = "true" ]; then apk add --no-cache libreoffice ttf-dejavu ttf-liberation; fi \
 && if [ "$WITH_CALIBRE" = "true" ]; then \
      apk add --no-cache calibre \
      || echo "WARNING: Calibre isn't available for this platform; the eBook Reader won't open AZW3, Word, RTF, ODT or LIT books." >&2; \
    fi
RUN if [ "$WITH_KCC" = "true" ]; then \
      ( apk add --no-cache python3 py3-pip git \
        && apk add --no-cache --virtual .kcc-build build-base python3-dev jpeg-dev zlib-dev \
        && git clone --depth 1 --branch "$KCC_VERSION" https://github.com/ciromattia/kcc /opt/kcc \
        && python3 -m venv /opt/kcc/venv \
        && /opt/kcc/venv/bin/pip install --no-cache-dir --prefer-binary -r /opt/kcc/requirements-docker.txt \
        && printf '#!/bin/sh\ncd /opt/kcc && exec /opt/kcc/venv/bin/python kcc-c2e.py "$@"\n' > /usr/local/bin/kcc-c2e \
        && chmod +x /usr/local/bin/kcc-c2e \
        && apk del .kcc-build ) \
      || echo "WARNING: Kindle Comic Converter couldn't be installed; Book Manager won't convert comics and manga." >&2; \
    fi
# Calibre's tools run without a screen.
ENV QT_QPA_PLATFORM=offscreen
WORKDIR /app
COPY package.json *.js ./
COPY romvault ./romvault
COPY public ./public
ENV NODE_ENV=production PORT=8080 CONFIG_PATH=/config/config.json
VOLUME /config
EXPOSE 8080
USER node
CMD ["node", "server.js"]
