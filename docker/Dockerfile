# PHP 8.5.14 (Alpine) Dockerfile for Laravel
FROM php:8.5.14-fpm-alpine

# Install system dependencies
RUN apk add --no-cache \
    bash \
    shadow \
    git \
    curl \
    libpng-dev \
    libjpeg-turbo-dev \
    libwebp-dev \
    libxpm-dev \
    freetype-dev \
    icu-dev \
    zlib-dev \
    libzip-dev \
    oniguruma-dev \
    postgresql-dev \
    sqlite-dev \
    libxml2-dev \
    g++ \
    make \
    autoconf \
    gcc \
    gmp-dev \
    openssl-dev \
    && pecl install redis \
    && docker-php-ext-enable redis \
    && docker-php-ext-configure gd --with-freetype --with-jpeg --with-webp --with-xpm \
    && docker-php-ext-install -j$(nproc) gd intl pdo pdo_mysql pdo_pgsql pdo_sqlite zip bcmath xml gmp

# Fail the build if the official image tag does not contain the patched runtime.
RUN php -r 'if (PHP_VERSION_ID < 80514) { fwrite(STDERR, "PHP 8.5.14 or newer is required.\n"); exit(1); }'

# Install Composer
COPY --from=composer:2.11.4 /usr/bin/composer /usr/bin/composer

# Install Larastan and PHP CS Fixer globally
RUN composer global require nunomaduro/larastan friendsofphp/php-cs-fixer --prefer-dist --no-interaction

# Add Composer global bin to PATH
ENV PATH="/root/.composer/vendor/bin:$PATH"

# Use the same exact Node.js security baseline as CI and production asset builds.
COPY --from=node:22.23.4-alpine /usr/local/bin/node /usr/local/bin/node
COPY --from=node:22.23.4-alpine /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
RUN apk add --no-cache libatomic libstdc++ \
    && ln -s /usr/local/lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s /usr/local/lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
    && test "$(node --version)" = "v22.23.4"

ENV APPUSER=feedarium

# Create non-root user with home and bash shell, set permissions
RUN adduser -D -u 1000 -h /home/"$APPUSER" -s /bin/bash "$APPUSER" \
    && mkdir -p /var/www/html \
    && chown -R "$APPUSER":"$APPUSER" /var/www/html

WORKDIR /var/www/html

USER "$APPUSER"

CMD ["php-fpm"]
