FROM node:26-alpine AS build
WORKDIR /site
COPY build.ts ./
COPY src/ src/
COPY public/ public/
RUN node build.ts dist

FROM nginx:1.31.11-alpine@sha256:25a0ee122bb000ec1286aa01f6dd34c8e01fb1a2c730e723398c513093cdc2c8
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /site/dist/ /usr/share/nginx/html/
