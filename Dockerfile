# Pulse runs on Electron (https://github.com/atom36942/electron): the program is installed at a
# fixed version, and the project is only the files copied below. To upgrade, change the version.
FROM rust:1-slim AS build
ARG ELECTRON_VERSION=v2.0.0
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
RUN cargo install --git https://github.com/atom36942/electron --tag ${ELECTRON_VERSION} --root /out electron

FROM debian:stable-slim
RUN useradd --create-home --uid 1000 pulse
COPY --from=build /out/bin/electron /usr/local/bin/electron
WORKDIR /app
COPY --chown=pulse schema.json api.json settings.json ./
COPY --chown=pulse static ./static
USER pulse
# The secrets come from the host's environment (no .env in the image); the host sets PORT.
EXPOSE 8000
CMD ["electron"]
