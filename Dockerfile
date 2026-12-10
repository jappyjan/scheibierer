# Stage 1: build the Next.js application (standalone output)
# Debian (glibc) based so the node binary can be reused in the final image.
FROM node:24-bookworm-slim AS builder

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .
RUN npm run build


# Stage 2: production image with OrcaSlicer
FROM linuxserver/orcaslicer

ENV SLICER_EXECUTABLE_PATH=/opt/orcaslicer/AppRun \
    NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0

# Reuse the node runtime of the build stage instead of piping an installer
# script from the internet into a shell.
COPY --from=builder /usr/local/bin/node /usr/local/bin/node

WORKDIR /app

COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/original-bbl-configs ./original-bbl-configs
COPY --from=builder /app/base-configs ./base-configs

# Run as the unprivileged user of the linuxserver base image. The base image
# grants it passwordless sudo (meant for its desktop), which we revoke.
RUN mkdir -p /app/tmp && chown -R abc:abc /app/tmp \
    && (gpasswd -d abc sudo || true) \
    && sed -i 's/^%sudo\s\+ALL=(ALL:ALL)\s\+NOPASSWD:\s\+ALL/%sudo ALL=(ALL:ALL) ALL/' /etc/sudoers
USER abc

EXPOSE 3000
ENTRYPOINT []
CMD ["node", "server.js"]
