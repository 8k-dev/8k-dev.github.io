# Build context: repository root
#   docker build -f launch/docker/Dockerfile \
#     --build-arg EXPO_PUBLIC_SUPABASE_URL=https://xxx.supabase.co \
#     --build-arg EXPO_PUBLIC_SUPABASE_ANON_KEY=sb_publishable_xxx \
#     -t supersellscanner-web .

# syntax=docker/dockerfile:1

FROM node:22-alpine AS build
WORKDIR /app

ENV CI=1 \
    EXPO_NO_TELEMETRY=1

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

# These are PUBLIC values. Never pass a service-role key or API secret as a
# build arg: build args are stored in image metadata and inlined into JS.
ARG EXPO_PUBLIC_SUPABASE_URL
ARG EXPO_PUBLIC_SUPABASE_ANON_KEY
ARG EXPO_PUBLIC_SENTRY_DSN
ARG EXPO_PUBLIC_APP_URL
ARG EXPO_PUBLIC_SUPPORT_EMAIL

ENV EXPO_PUBLIC_SUPABASE_URL=$EXPO_PUBLIC_SUPABASE_URL \
    EXPO_PUBLIC_SUPABASE_ANON_KEY=$EXPO_PUBLIC_SUPABASE_ANON_KEY \
    EXPO_PUBLIC_SENTRY_DSN=$EXPO_PUBLIC_SENTRY_DSN \
    EXPO_PUBLIC_APP_URL=$EXPO_PUBLIC_APP_URL \
    EXPO_PUBLIC_SUPPORT_EMAIL=$EXPO_PUBLIC_SUPPORT_EMAIL

RUN npx expo export --platform web

FROM nginx:1.27-alpine AS runtime

RUN rm /etc/nginx/conf.d/default.conf
COPY launch/docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=3s --retries=3 \
  CMD wget -qO- http://127.0.0.1/healthz || exit 1
