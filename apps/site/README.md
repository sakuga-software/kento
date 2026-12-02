# Site

The landing page of Kentō, served at <https://kento-review.com>. One static HTML page, no build step.

```sh
docker build -t kento-site apps/site
docker run --rm -p 8080:80 kento-site
```

The hero photo (`public/paper.jpg`) is a generated stand-in. Replace it with a real photo before a launch.
