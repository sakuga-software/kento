# Site

The site of Kentō, served at <https://kento-review.com>: the landing page and the documentation.

Each page is an HTML fragment in `src/pages/`, with a front matter comment for its title, its
description and its path. `build.ts` puts each fragment in the shared layout (`src/site.css`,
`src/docs.css`, `src/logo.svg`), copies `public/`, and writes the pages and `sitemap.xml` to
`dist/`. There is no dependency.

```sh
node apps/site/build.ts                        # writes apps/site/dist
docker build -t kento-site apps/site           # builds the pages, then serves them with nginx
docker run --rm -p 8080:80 kento-site
```

The Content-Security-Policy of `nginx.conf` allows no script and inline styles only, so each page
carries its CSS.

The hero photo (`public/paper.jpg`) is a generated stand-in. Replace it with a real photo before a launch.
