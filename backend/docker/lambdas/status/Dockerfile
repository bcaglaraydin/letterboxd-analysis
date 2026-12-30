# syntax=docker/dockerfile:1
# LETTERBOXD ANALYSIS - STATUS LAMBDA
# ==============================================================================
# Handles: GET /analysis/status - Returns analysis status and game data
# Browser: Not required - uses lightweight base image + pruned node_modules
# ==============================================================================

FROM --platform=$BUILDPLATFORM node:24-slim AS builder
WORKDIR /build

# Install git before copying lockfiles so apt layer stays cached across dep updates
# hadolint ignore=DL3008
RUN apt-get update && \
    apt-get install -y --no-install-recommends git ca-certificates && \
    rm -rf /var/lib/apt/lists/*

# Copy from native runner and install locked prod dependencies (no QEMU).
# GH_PAT is mounted via BuildKit secret (never ARG/env) and scrubbed via trap so
# no credentials ever leak into builder layers or public GitHub Actions caches.
COPY package*.json ./
RUN --mount=type=cache,target=/root/.npm \
    --mount=type=secret,id=gh_pat \
    set -eu; \
    trap 'rm -rf /root/.gitconfig /root/.npm/_logs' EXIT; \
    if [ -s /run/secrets/gh_pat ]; then \
      AUTH_HEADER="$(node -e "const t=require('fs').readFileSync('/run/secrets/gh_pat','utf8').trim(); if(t) process.stdout.write(Buffer.from('x-access-token:'+t).toString('base64'));")"; \
      if [ -n "$AUTH_HEADER" ]; then \
        git config --global http.https://github.com/.extraheader "AUTHORIZATION: basic ${AUTH_HEADER}"; \
        git config --global --add url."https://github.com/".insteadOf "ssh://git@github.com/"; \
        git config --global --add url."https://github.com/".insteadOf "git@github.com:"; \
      fi; \
    fi; \
    npm ci --omit=dev --no-audit --no-fund; \
    node -e "const fs=require('fs'),p=JSON.parse(fs.readFileSync('package.json','utf8')); for (const k of ['playwright-core','playwright-extra','puppeteer-extra-plugin-stealth','letterboxd-scraper-engine','cheerio','express','cors','@aws-sdk/client-cloudwatch','@aws-sdk/client-sqs','@middy/core','@middy/http-cors','@middy/http-error-handler','jsonwebtoken','p-limit']) delete p.dependencies[k]; fs.writeFileSync('package.json', JSON.stringify(p,null,2));"; \
    npm prune --omit=dev --offline --no-audit --no-fund; \
    rm -f /build/node_modules/.package-lock.json

# Now transition to the actual ARM64 runtime image
FROM public.ecr.aws/lambda/nodejs:24

# Copy the pruned node_modules from the native builder (omit package-lock.json at runtime)
COPY --from=builder /build/node_modules ${LAMBDA_TASK_ROOT}/node_modules
COPY package.json ${LAMBDA_TASK_ROOT}/

# Copy application source code
COPY src/ ${LAMBDA_TASK_ROOT}/src/

# Handler configuration
CMD ["src/handlers/getAnalysisStatusHandler.handler"]
