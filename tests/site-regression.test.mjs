import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, before, test } from "node:test";
import { readFile, readdir, rm, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.join(root, ".test-public");
const cache = path.join(root, ".test-cache");
const analyticsId = "G-LPLDLSPHQL";

const readSource = (relativePath) =>
  readFile(path.join(root, relativePath), "utf8");

const readBuilt = (relativePath) =>
  readFile(path.join(output, relativePath), "utf8");

const occurrences = (text, needle) => text.split(needle).length - 1;

before(async () => {
  await Promise.all([
    rm(output, { recursive: true, force: true }),
    rm(cache, { recursive: true, force: true }),
  ]);

  const sassDir = path.join(root, "node_modules", "sass-embedded-linux-x64", "dart-sass");
  const buildPath = existsSync(sassDir) ? sassDir + path.delimiter + process.env.PATH : process.env.PATH;
  const build = spawnSync(
    "hugo",
    [
      "--gc",
      "--minify",
      "--environment",
      "production",
      "--cacheDir",
      cache,
      "--destination",
      output,
    ],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, PATH: buildPath, HUGO_ENVIRONMENT: "production" },
    },
  );

  assert.equal(
    build.status,
    0,
    ["Hugo production build failed.", build.stdout, build.stderr]
      .filter(Boolean)
      .join("\n"),
  );
});

after(async () => {
  await Promise.all([
    rm(output, { recursive: true, force: true }),
    rm(cache, { recursive: true, force: true }),
  ]);
});

test("Hugo generates the site's core routes", async () => {
  const routes = [
    "index.html",
    "404.html",
    "contact/index.html",
    "tools/index.html",
    "search/index.html",
    "tools/domain-lookup/index.html",
    "ru/tools/index.html",
    "index.json",
  ];

  for (const route of routes) {
    const details = await stat(path.join(output, route));
    assert.ok(details.isFile(), route + " should be a generated file");
    assert.ok(details.size > 100, route + " should not be empty");
  }
});

test("production builds exclude the localhost status taskbar", async () => {
  const html = await readBuilt("index.html");
  assert.doesNotMatch(html, /data-chat-devbar/);
  assert.doesNotMatch(html, /Local link/);
  assert.doesNotMatch(html, /host-environment-banner/);
});

test("rendered homepages never leak shortcode syntax or corrupted Unicode", async () => {
  for (const page of ["index.html", "ru/index.html"]) {
    const html = await readBuilt(page);
    assert.doesNotMatch(html, /\{\{[<%]/, page + " leaked Hugo shortcode syntax");
    assert.doesNotMatch(html, /�/, page + " contains a Unicode replacement character");
  }
});

test("every core page contains exactly one Google Analytics tag", async () => {
  const pages = [
    "index.html",
    "404.html",
    "contact/index.html",
    "tools/index.html",
    "search/index.html",
    "tools/domain-lookup/index.html",
  ];

  for (const page of pages) {
    const html = await readBuilt(page);
    assert.equal(
      occurrences(html, "googletagmanager.com/gtag/js?id=" + analyticsId),
      1,
      page + " must load GA exactly once",
    );
    assert.equal(
      occurrences(html, 'gtag("config","' + analyticsId + '")'),
      1,
      page + " must configure GA exactly once",
    );
  }
});

test("search index is populated, unique, and includes useful previews", async () => {
  const entries = JSON.parse(await readBuilt("index.json"));
  assert.ok(entries.length >= 5, "search index unexpectedly contains too few pages");

  const links = entries.map((entry) => entry.link);
  assert.equal(new Set(links).size, links.length, "search index contains duplicate URLs");

  const tool = entries.find((entry) => entry.link === "/tools/domain-lookup/");
  assert.ok(tool, "domain lookup tool is missing from search");
  assert.ok(tool.summary.length > 40, "search preview should contain useful text");
  assert.ok(links.every((link) => !/\/(author|experience|skills|resume|blog|education)\//.test(link)), "personal pages must not appear in search");

  const template = await readSource("layouts/_default/index.json");
  assert.match(template, /Scratch\.Set "index" slice/);
  assert.match(template, /RawContent \| markdownify \| plainify/);
});

test("search client uses the language-aware index and deduplicates results", async () => {
  const [script, template] = await Promise.all([
    readSource("static/js/search.js"),
    readSource("layouts/_default/search.html"),
  ]);

  assert.match(script, /dataset\.searchIndex/);
  assert.match(script, /new Map\(/);
  assert.match(script, /buildSnippet\(item\)/);
  assert.doesNotMatch(script, /No preview available/);
  assert.match(template, /data-search-index=/);
});

test("contact route provides the F12 support and personal-site handoff", async () => {
  for (const route of ["contact/index.html", "ru/contact/index.html"]) {
    const html = await readBuilt(route);
    assert.doesNotMatch(html, /data-chat-start-form/);
    assert.match(html, /https:\/\/tolochko\.ru\/(?:ru\/)?contact\//);
  }
});

test("personal archive is absent from F12 output and navigation", async () => {
  for (const prefix of ["", "ru/"]) {
    for (const section of ["experience", "education", "skills", "resume", "blog", "denistolochko"]) {
      const redirect = await readBuilt(prefix + section + "/index.html");
      assert.match(redirect, /name="?robots"? content="?noindex/);
      assert.match(redirect, /https:\/\/tolochko\.ru\//);
      assert.doesNotMatch(redirect, /class="?site-header/);
    }
    const html = await readBuilt(prefix + "index.html");
    assert.match(html, /F12 Lab/);
    const footer = html.slice(html.indexOf("<footer"));
    assert.match(footer, /href=[^>]*author\//);
    assert.doesNotMatch(html.slice(0, html.indexOf("<footer")), /https:\/\/tolochko\.ru\/(?:ru\/)?about\//);
    const author = await readBuilt(prefix + "author/index.html");
    assert.match(author, /https:\/\/tolochko\.ru\/(?:ru\/)?about\//);
    assert.doesNotMatch(html, /linkedin\.com\/in\/denistolochko|twitter\.com\/denistolochko/);
  }
});

test("shared grid, responsive layout, and transparent fields stay intact", async () => {
  const css = await readSource("assets/css/custom.css");

  assert.match(css, /body,\s*body\.home\s*\{[\s\S]*background-size:\s*52px 52px/);
  assert.match(css, /@media \(max-width:\s*575px\)[\s\S]*background-size:\s*44px 44px/);
  assert.match(css, /contact__form input,[\s\S]*background:\s*transparent !important/);
  assert.match(css, /contact__form input,[\s\S]*color:\s*var\(--summer-ink\) !important/);
  assert.match(css, /@media \(max-width:\s*767px\)/);
  assert.match(css, /body\.home \.summer-hero \{[\s\S]*max-width: 1180px[\s\S]*width: calc\(100% - 3rem\)/);
  assert.match(css, /body\.home \.header > \.container \{[\s\S]*max-width: 1180px[\s\S]*width: calc\(100% - 3rem\)/);
  assert.match(css, /@media \(max-width:\s*575px\)[\s\S]*\.summer-signal\s*\{[\s\S]*min-height:\s*100svh/);
  assert.doesNotMatch(css, /preferences-unlocked|summer-signal__quarter|summer-signal__ring--two/);
});

test("homepage mini slideshow keeps its ten-second interval and controls", async () => {
  const [script, html] = await Promise.all([
    readSource("static/js/signal-carousel.js"),
    readBuilt("index.html"),
  ]);

  assert.match(script, /dataset\.interval\) \|\| 10000/);
  assert.match(script, /prefers-reduced-motion:\s*reduce/);
  assert.match(script, /IntersectionObserver/);
  assert.match(script, /querySelectorAll\("\[data-signal-pads\]"\)/);
  assert.match(script, /querySelectorAll\("\[data-signal-wheel\]"\)/);
  assert.match(script, /orbit\.playbackRate/);
  assert.doesNotMatch(script, /data-preference-ring|data-ring-action|data-ring-center|preferences-unlocked/);
  assert.doesNotMatch(script, /MediaRecorder|data-signal-recorder/);
  assert.match(html, /data-signal-carousel/);
  assert.match(html, /data-interval=10000/);
  assert.equal(occurrences(html, "data-signal-slide"), 6);
  assert.match(html, /Reliable systems/);
  assert.match(html, /Remove toil/);
  assert.match(html, /Least privilege/);
  assert.match(html, /Clear handoffs/);
  assert.doesNotMatch(html, /15\+ years/);
  assert.match(html, /data-signal-pads/);
  assert.match(html, /data-signal-wheel/);
  assert.doesNotMatch(html, /data-signal-recorder|data-record-download/);
  assert.doesNotMatch(html, /data-preference-ring|data-ring-action|summer-signal__quarter/);
  assert.doesNotMatch(html, /summer-signal__shortcut-guide|RING SHORTCUTS/);
  assert.doesNotMatch(html, /localStorage\.getItem\("preferences-unlocked"\)/);
  assert.match(html, /signal-carousel\.js/);

  const padGrid = html.match(/data-signal-pads[^>]*>([\s\S]*?)<\/div>/);
  assert.ok(padGrid, "performance pad grid is missing");
  assert.equal(
    occurrences(padGrid[1], "<span"),
    12,
    "performance grid must retain twelve sound pads",
  );
});

test("only tile four plays the supplied coffee track and tiles stay hidden on mobile", async () => {
  const [script, css, html, audio] = await Promise.all([
    readSource("static/js/signal-carousel.js"),
    readSource("assets/css/custom.css"),
    readBuilt("index.html"),
    stat(path.join(output, "audio/sound-04.mp3")),
  ]);

  assert.match(script, /classList\.add\("is-hit"\)/);
  assert.match(script, /if \(index === 3\)[\s\S]*playCoffeeTrack\(\)/);
  assert.match(script, /new Audio\("\/audio\/sound-04\.mp3"\)/);
  assert.match(script, /coffeeTrack\.play\(\)/);
  assert.match(script, /classList\.add\("is-coffee-active"\)/);
  assert.doesNotMatch(script, /autoplay|AudioContext|playPadSound|signal-sound-set/);
  assert.ok(audio.isFile());
  assert.ok(audio.size > 1000, "coffee track must not be empty");
  assert.match(html, /data-signal-pads/);
  assert.doesNotMatch(html, /data-signal-sets|data-signal-set=/);
  assert.match(css, /Visual-only signal panel:[\s\S]*summer-signal__grid\[data-signal-pads\][\s\S]*display: none !important/);
  assert.match(css, /span:nth-child\(4\):hover[\s\S]*linear-gradient\(145deg, #a87958, #5d3b29\)/);
});



test("language and theme controls are always visible, not gated behind a hidden trigger", async () => {
  const [partial, script, css, english, russian] = await Promise.all([
    readSource("layouts/partials/site-controls.html"),
    readSource("static/js/site-controls.js"),
    readSource("assets/css/custom.css"),
    readBuilt("index.html"),
    readBuilt("ru/index.html"),
  ]);

  assert.match(partial, /site-controls__lang/);
  assert.match(partial, /data-theme-toggle/);
  assert.doesNotMatch(partial, /dropdown-toggle|data-bs-toggle="dropdown"/);

  assert.match(script, /data-bs-theme", next\)/);
  assert.match(script, /localStorage\.setItem\(STORAGE_KEY, next\)/);
  assert.match(script, /prefers-color-scheme: dark/);

  assert.doesNotMatch(css, /\.site-controls[\s\S]{0,400}display:\s*none !important/);
  assert.match(css, /\.site-controls__lang,\s*\n\.site-controls__theme\s*\{/);

  assert.match(english, /class=site-controls/);
  assert.match(english, /data-theme-toggle/);
  assert.match(english, /class=site-controls__lang href=\.\/ru\/[^>]*>RU<\/a>/);
  assert.match(russian, /class=site-controls__lang href=\.\.\/[^>]*>EN<\/a>/);

  assert.doesNotMatch(english + russian, /data-preference-ring|preferences-unlocked|dropdown language-selector|dropdown theme-selector/);
});

test("every Russian nav menu URL resolves to a real page in the build", async () => {
  const toml = await readSource("hugo.toml");
  const section = toml.split("[languages.ru.menus]")[1]?.split(/\n\[(?!\[languages\.ru\.menus)/)[0] || "";
  const urls = [...section.matchAll(/URL\s*=\s*["']([^"']+)["']/g)]
    .map((match) => match[1])
    .filter((url) => url.startsWith("/ru/"));

  assert.ok(urls.length >= 4, "expected several /ru/... URLs in [languages.ru.menus] to check");

  for (const url of urls) {
    const relPath = `${url.replace(/^\/|\/$/g, "")}/index.html`;
    await assert.doesNotReject(
      readBuilt(relPath),
      `RU nav menu links to ${url}, which has no .ru.md translation (missing ${relPath} in the build)`,
    );
  }
});




test("breadcrumb bar and content sections don't fight over horizontal sizing", async () => {
  // .breadcrumb-bar and main#main-content both carry Bootstrap's plain
  // .container class, which already aligns them at the same left edge.
  // A previous bug gave .breadcrumb-bar (and separately, .tools-page/
  // .tools-hub and friends) their own competing max-width/width/margin
  // overrides, computed relative to different, mismatched containing
  // blocks, which pushed them out of alignment with each other. Neither
  // should reintroduce an independent width override.
  const css = await readSource("assets/css/custom.css");

  assert.doesNotMatch(css, /\.breadcrumb-bar\s*\{[^}]*max-width/);
  assert.doesNotMatch(css, /\.breadcrumb-bar\s*\{[^}]*width:\s*calc/);
  assert.doesNotMatch(
    css,
    /main:not\(\.home-container\) > section,[\s\S]*?\.tools-hub\s*\{[^}]*max-width/,
  );
});


test("domain inspector exposes explicit RDAP reliability states in both languages", async () => {
  const [client, english, russian] = await Promise.all([
    readSource("static/js/tools/domain-lookup.js"),
    readSource("content/tools/domain-lookup.md"),
    readSource("content/tools/domain-lookup.ru.md"),
  ]);

  for (const state of ["ok", "unsupported", "not_found", "temporary_error", "invalid_response"]) {
    assert.match(client, new RegExp(`${state}:`));
  }
  assert.match(client, /data[.]registrationLookup/);
  assert.match(english, /data-field="rdapLookup"/);
  assert.match(english, /data-field="rdapSource"/);
  assert.match(russian, /data-field="rdapLookup"/);
  assert.match(russian, /data-field="rdapSource"/);
});


test("domain inspector exposes an accessible resolver consensus matrix in both languages", async () => {
  const [client, css, english, russian] = await Promise.all([
    readSource("static/js/tools/domain-lookup.js"),
    readSource("assets/css/custom.css"),
    readSource("content/tools/domain-lookup.md"),
    readSource("content/tools/domain-lookup.ru.md"),
  ]);

  for (const page of [english, russian]) {
    assert.match(page, /data-resolver-consensus/);
    assert.match(page, /data-consensus-body/);
    for (const counter of ["match", "different", "dnssecDisagreement", "unavailable"]) {
      assert.match(page, new RegExp(`data-consensus-count=\"${counter}\"`));
    }
  }
  assert.match(client, /renderConsensus\(data[.]consensus\)/);
  assert.match(client, /replaceChildren\(\)/);
  assert.doesNotMatch(client, /[.]innerHTML\s*=/);
  assert.match(css, /[.]resolver-consensus__viewport\s*\{\s*overflow-x:\s*auto/);
  assert.match(css, /[.]resolver-consensus__viewport:focus-visible/);
  assert.match(css, /@media \(max-width:\s*700px\)[\s\S]*[.]resolver-consensus__counts\s*\{\s*grid-template-columns:\s*repeat\(2, 1fr\)/);
});


test("domain inspector exposes a durable, accessible propagation-watch timeline", async () => {
  const [client, css, migration, alertMigration, worker, wrangler, english, russian] = await Promise.all([
    readSource("static/js/tools/domain-lookup.js"),
    readSource("assets/css/custom.css"),
    readSource("migrations/0005_domain_watches.sql"),
    readSource("migrations/0006_domain_watch_alerts.sql"),
    readSource("src/worker.ts"),
    readSource("wrangler.toml"),
    readSource("content/tools/domain-lookup.md"),
    readSource("content/tools/domain-lookup.ru.md"),
  ]);

  for (const page of [english, russian]) {
    assert.match(page, /data-domain-watch/);
    assert.match(page, /data-watch-form/);
    assert.match(page, /data-watch-report/);
    assert.match(page, /data-watch-samples tabindex="0" role="region"/);
    assert.match(page, /seven days|семь дней/);
  }
  assert.match(client, /api\/domain-watch/);
  assert.match(client, /setInterval[\s\S]*document[.]hidden/);
  assert.match(client, /navigator[.]clipboard[.]writeText/);
  assert.match(client, /watchSamples[.]replaceChildren/);
  assert.doesNotMatch(client, /[.]innerHTML\s*=/);
  assert.match(css, /[.]domain-watch__timeline[\s\S]*overflow-y:\s*auto/);
  assert.match(css, /[.]domain-watch__timeline:focus-visible/);
  assert.match(css, /@media \(prefers-reduced-motion:\s*reduce\)[\s\S]*domain-watch__status/);
  assert.match(migration, /CREATE TABLE domain_watches/);
  assert.match(migration, /CREATE TABLE domain_watch_samples/);
  assert.match(migration, /CHECK \(status IN \('active', 'completed'\)\)/);
  assert.match(migration, /FOREIGN KEY \(watch_id\) REFERENCES domain_watches/);
  assert.match(alertMigration, /CREATE TABLE domain_watch_alerts/);
  assert.match(alertMigration, /'changed', 'diverged', 'converged', 'completed'/);
  assert.match(alertMigration, /event_key TEXT NOT NULL UNIQUE/);
  assert.match(worker, /flushDomainWatchAlerts/);
  assert.match(worker, /classifyDomainWatchAlert/);
  assert.match(wrangler, /DNS_WATCH_TELEGRAM_DOMAINS = "f12[.]biz,zolotoy-telenok42[.]ru"/);
  assert.match(wrangler, /"2-59\/5 [*] [*] [*] [*]"/);
});


test("legacy personal routes have matching cross-domain redirect fallbacks", async () => {
  const rules = (await readBuilt("_redirects")).trim().split("\n");
  assert.ok(rules.length >= 140);
  const seen = new Set();
  for (const rule of rules) {
    const [source, target, status] = rule.split(/\s+/);
    assert.equal(status, "301");
    assert.match(target, /^https:\/\/tolochko\.ru\//);
    assert.ok(!seen.has(source), `duplicate redirect ${source}`);
    seen.add(source);
    const html = await readBuilt(source.slice(1) + "index.html");
    assert.ok(html.includes(target), `fallback mismatch for ${source}`);
    assert.match(html, /http-equiv="?refresh/);
    assert.match(html, /name="?robots"? content="?noindex/);
  }
});
