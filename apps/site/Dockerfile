FROM node:26-alpine AS build
WORKDIR /site
COPY build.ts ./
COPY src/ src/
COPY public/ public/
RUN node build.ts dist

FROM nginx:1.31.10-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /site/dist/ /usr/share/nginx/html/
