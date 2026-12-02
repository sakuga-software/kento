import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const root = import.meta.dirname;
const origin = "https://kento-review.com";
const out = join(root, process.argv[2] ?? "dist");

type Page = {
  file: string;
  path: string;
  title: string;
  description: string;
  ogDescription: string;
  section: string;
  noindex: boolean;
  head: string;
  body: string;
};

const read = (file: string) => readFileSync(join(root, file), "utf8");
const css = read("src/site.css");
const docsCss = read("src/docs.css");
const logo = read("src/logo.svg");

function listPages(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return listPages(full);
    return entry.name.endsWith(".html") ? [full] : [];
  });
}

function parse(file: string): Page {
  const text = readFileSync(file, "utf8");
  const match = /^<!--\n([\s\S]*?)\n-->\n/.exec(text);
  if (!match) throw new Error(`${file}: the page must start with a front matter comment`);
  const meta = Object.fromEntries(
    match[1].split("\n").map((line) => {
      const at = line.indexOf(":");
      return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
    }),
  );
  for (const key of ["title", "description", "path"]) {
    if (!meta[key]) throw new Error(`${file}: the front matter has no ${key}`);
  }
  let body = text.slice(match[0].length);
  const scripts = body.match(/<script type="application\/ld\+json">[\s\S]*?<\/script>\n?/g) ?? [];
  for (const script of scripts) body = body.replace(script, "");
  return {
    file,
    path: meta.path,
    title: meta.title,
    description: meta.description,
    ogDescription: meta.ogDescription || meta.description,
    section: meta.section ?? "",
    noindex: meta.noindex === "true",
    head: scripts.join(""),
    body,
  };
}

const escape = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

const navLinks = [
  ["/#findings", "How it works"],
  ["/#cost", "Cost"],
  ["/docs/", "Docs"],
  ["/compare/", "Compare"],
];

function nav(page: Page): string {
  const links = navLinks
    .filter(([href]) => href !== "/compare/" || pages.some((p) => p.path === "/compare/"))
    .map(([href, label]) => {
      const current = page.section && href === `/${page.section}/` ? ' aria-current="page"' : "";
      return `<a href="${href}" class="nolink"${current}>${label}</a>`;
    })
    .join("\n");
  return `<header>
<nav aria-label="Main" class="wrap nav">
<a href="/" aria-label="Kentō, home" style="display:inline-flex"><svg class="logo" viewBox="0 0 398.95 100" width="104" height="26" aria-hidden="true"><use href="#logo"/></svg></a>
<div class="nav-links">
${links}
</div>
<a href="https://github.com/sakuga-software/kento" class="nolink gh-link" style="font-size:15px">GitHub</a>
<a class="pill primary sm" href="/docs/quickstart/">Read the quickstart</a>
</nav>
</header>`;
}

const footer = `<footer class="foot">
<div class="wrap">
<svg class="logo" viewBox="0 0 398.95 100" width="80" height="20" role="img" aria-label="Kentō"><use href="#logo"/></svg>
<span class="cap grow">AGPL-3.0. Built by <a href="https://sakuga.dev" class="nolink">Sakuga Software</a> in Bordeaux.</span>
<a href="/docs/" class="cap nolink">Docs</a>
<a href="/docs/security/" class="cap nolink">Security</a>
<a href="https://github.com/sakuga-software/kento" class="cap nolink">GitHub</a>
</div>
</footer>`;

const docsNav: [string, [string, string][]][] = [
  ["Start", [["/docs/", "Introduction"], ["/docs/quickstart/", "Quickstart"]]],
  ["Concepts", [["/docs/findings/", "Findings and the score"]]],
  ["Security", [["/docs/security/", "What leaves your network"]]],
  ["Reference", [["/docs/benchmark/", "How we test prompt changes"]]],
];

function docsShell(page: Page): string {
  const groups = docsNav
    .map(([group, links]) => {
      const items = links
        .map(([href, label]) => {
          const current = href === page.path ? ' aria-current="page"' : "";
          return `<li><a href="${href}"${current}>${label}</a></li>`;
        })
        .join("");
      return `<div><p>${group}</p><ul>${items}</ul></div>`;
    })
    .join("\n");
  return `<div class="wrap docs">
<nav class="side" aria-label="Documentation">
${groups}
</nav>
<article class="doc">
${page.body}</article>
</div>
`;
}

function render(page: Page): string {
  const url = origin + page.path;
  const style = page.section === "docs" || page.section === "compare" ? css + docsCss : css;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(page.title)}</title>
<meta name="description" content="${escape(page.description)}">
${page.noindex ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${url}">`}
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#f3f2ee" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#151413" media="(prefers-color-scheme: dark)">
<meta property="og:type" content="website">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${escape(page.title)}">
<meta property="og:description" content="${escape(page.ogDescription)}">
<meta property="og:image" content="${origin}/og.jpg">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:site_name" content="Kentō">
<meta name="twitter:card" content="summary_large_image">
${page.head}<link rel="icon" href="/seal.svg" type="image/svg+xml">
<link rel="preload" href="/fonts/archivo-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
<style>
${style}</style>
</head>
<body>
<svg width="0" height="0" style="position:absolute" aria-hidden="true">
${logo}</svg>
<a class="skip" href="#top">Skip to content</a>

${nav(page)}

<main id="top">
${page.section === "docs" ? docsShell(page) : page.section === "compare" ? `<div class="wrap page">\n<article class="doc">\n${page.body}</article>\n</div>\n` : page.body}</main>

${footer}
</body>
</html>
`;
}

function outputFile(path: string): string {
  if (path.endsWith(".html")) return join(out, path);
  if (!path.endsWith("/")) throw new Error(`${path}: a page path must end with / or .html`);
  return join(out, path, "index.html");
}

const pages = listPages(join(root, "src/pages")).map(parse);
const paths = new Set<string>();
for (const page of pages) {
  if (paths.has(page.path)) throw new Error(`${relative(root, page.file)}: ${page.path} is used twice`);
  paths.add(page.path);
}

rmSync(out, { recursive: true, force: true });
cpSync(join(root, "public"), out, { recursive: true });
for (const page of pages) {
  const file = outputFile(page.path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, render(page));
}

const today = new Date().toISOString().slice(0, 10);
const urls = pages
  .filter((page) => !page.noindex)
  .sort((a, b) => a.path.localeCompare(b.path))
  .map((page) => `  <url><loc>${origin}${page.path}</loc><lastmod>${today}</lastmod></url>`)
  .join("\n");
writeFileSync(
  join(out, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`,
);

console.log(`${pages.length} pages in ${relative(process.cwd(), out) || "."}`);
