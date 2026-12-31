# syntax=docker/dockerfile:1
# LETTERBOXD ANALYSIS - BASE IMAGE
# ==============================================================================
# Contains: Node.js 24 runtime + Chromium + System dependencies
# This image is shared by all Lambda functions that need browser capabilities.
#
# Key considerations for running Chromium in Lambda containers:
# - HOME=/tmp is required because Chromium writes temp files to $HOME
# - System libraries for headless Chrome must be installed
# - /tmp is the only writable directory in Lambda
# - --no-shell installs only full Chromium (/opt/browsers/chromium-*), which
#   letterboxd-scraper-engine resolves when AWS_LAMBDA_FUNCTION_NAME is set
#   (true on AWS Lambda and local `docker compose up` via aws-lambda-rie).
#   For ad-hoc `--entrypoint node` runs, pass `-e AWS_LAMBDA_FUNCTION_NAME=local`.
#
# Build for local (amd64): docker build .
# Build for AWS (arm64):   docker build --platform linux/arm64 .
# ==============================================================================

FROM public.ecr.aws/lambda/nodejs:24

# ------------------------------------------------------------------------------
# Environment Variables for Lambda + Chromium
# ------------------------------------------------------------------------------
# HOME=/tmp is CRITICAL - Chromium writes temp files to $HOME which is not
# writable in Lambda by default. /tmp is the only writable directory.
ENV HOME=/tmp
ENV TMPDIR=/tmp

# Playwright configuration
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/browsers
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=0

# Chromium path for our application
ENV CHROMIUM_PATH=/opt/browsers

# Disable Chromium sandbox (required in Lambda/Docker)
ENV CHROME_DEVEL_SANDBOX=""

# ------------------------------------------------------------------------------
# System Dependencies for Chromium
# ------------------------------------------------------------------------------
# Required for headless Chromium on Amazon Linux 2023.
# install_weak_deps=0 skips unneeded Recommends/Supplements packages (AL2023 microdnf requires 0/false, not False).
RUN dnf install -y --setopt=install_weak_deps=0 \
    # Core dependencies for Chromium
    alsa-lib \
    atk \
    cups-libs \
    gtk3 \
    libdrm \
    libgbm \
    libXcomposite \
    libXdamage \
    libXext \
    libXfixes \
    libXrandr \
    libxkbcommon \
    mesa-libgbm \
    nspr \
    nss \
    nss-util \
    pango \
    # Graphics and rendering
    libX11 \
    libXcursor \
    libXi \
    libXrender \
    libXtst \
    # Additional Chrome dependencies
    at-spi2-atk \
    at-spi2-core \
    dbus-libs \
    expat \
    glib2 \
    # Fonts (critical for proper rendering, prevents blank pages)
    liberation-fonts \
    google-noto-sans-fonts \
    google-noto-cjk-fonts-common \
    # Additional libs often needed
    libxshmfence \
    xdg-utils \
    # Certificate authorities (for HTTPS)
    ca-certificates \
    # Clean up to reduce image size
    && dnf clean all \
    && rm -rf /var/cache/dnf /tmp/* /var/tmp/*

# ------------------------------------------------------------------------------
# Install Chromium for Playwright & Prepare /tmp
# ------------------------------------------------------------------------------
# Intentionally separate layer from dnf install so Playwright bumps reuse OS deps.
# Pin version to match package.json playwright-core version (1.58.0).
# - Ephemeral NPM_CONFIG_CACHE avoids baking a duplicate global playwright-core
#   copy or leaving an empty cache mountpoint in /tmp.
# - --no-shell skips chromium_headless_shell (~106 MB compressed / ~258 MB
#   uncompressed) which letterboxd-scraper-engine never resolves in Lambda/RIE
#   (it only loads /opt/browsers/chromium-*).
# - Remove unused ffmpeg binary (video recording is never enabled).
# hadolint ignore=DL3059
RUN NPM_CONFIG_CACHE=/tmp/.npm-cache npx --yes playwright-core@1.58.0 install chromium --no-shell && \
    rm -rf /opt/browsers/ffmpeg-* /tmp/.npm-cache /tmp/.npm && \
    chmod -R 755 /opt/browsers && \
    set -- /opt/browsers/chromium-* && \
    test -d "$1" && \
    ls -la /opt/browsers/ && \
    mkdir -p /tmp/.cache && \
    chmod -R 777 /tmp

# ------------------------------------------------------------------------------
# Create app directory structure
# ------------------------------------------------------------------------------
WORKDIR ${LAMBDA_TASK_ROOT}

# ------------------------------------------------------------------------------
# Default entry point (will be overridden by Lambda CMD)
# ------------------------------------------------------------------------------
CMD ["src/handlers/index.handler"]
