# syntax=docker/dockerfile:1

# Prepare an empty 0700 state directory owned by distroless nonroot (65532:65532)
# so fresh named/anonymous Docker volumes are writable without running as root.
FROM --platform=$BUILDPLATFORM debian:bookworm-slim AS state-dir
RUN install -d -m 0700 -o 65532 -g 65532 /data

FROM gcr.io/distroless/base-debian12:nonroot

ARG TARGETOS=linux
ARG TARGETARCH
ARG VERSION=0.1.0
ARG COMMIT=dev

LABEL org.opencontainers.image.title="Bloodfrost" \
      org.opencontainers.image.description="Clean-room, zero-dependency, single-binary LLM gateway written in Blood" \
      org.opencontainers.image.url="https://github.com/getbloodfrost/bloodfrost" \
      org.opencontainers.image.source="https://github.com/getbloodfrost/bloodfrost" \
      org.opencontainers.image.licenses="Apache-2.0" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${COMMIT}"

COPY --from=state-dir --chown=65532:65532 /data /data
COPY --chmod=0755 ${TARGETOS}/${TARGETARCH}/bloodfrost /usr/local/bin/bloodfrost

WORKDIR /data
ENV BLOODFROST_RUNTIME=docker
VOLUME ["/data"]
EXPOSE 8081
STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD ["/usr/local/bin/bloodfrost", "healthcheck", "127.0.0.1:8081"]

ENTRYPOINT ["/usr/local/bin/bloodfrost"]
CMD ["--config", "/config/gateway.json", "--listen", "0.0.0.0:8081", "--state", "/data"]
