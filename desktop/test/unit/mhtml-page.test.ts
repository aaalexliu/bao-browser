import assert from "node:assert/strict";
import test from "node:test";
import { mhtmlPage } from "../../src/app/host/mhtml-page";
import { ARCHIVE_PICTURE, archive, sampleArchive, type StoredFile } from "../support/mhtml";
import { mhtmlPage as pageOnMain } from "../support/mhtml-page-on-main";

function decoded(uri: string): string {
  return Buffer.from(uri.slice(uri.indexOf("base64,") + 7), "base64").toString("utf8");
}

test("an MHTML archive becomes one page that holds its stylesheets, pictures and frames, and names no other part", () => {
  const page = mhtmlPage(Buffer.from(sampleArchive()))!;
  assert.match(page, /<h1>October – Statement<\/h1>/, "quoted-printable UTF-8 reads back as text");
  assert.doesNotMatch(page, /cid:/);
  const sheets = [...page.matchAll(/<link rel="stylesheet" href="(data:text\/css;charset=utf-8;base64,[^"]+)"/g)].map((match) => decoded(match[1]!));
  assert.deepEqual(sheets, ["h1 { color: rgb(0, 200, 5); }", `body { background: url("data:image/png;base64,${ARCHIVE_PICTURE}"); }`]);
  assert.ok(page.includes(`<img src="data:image/png;base64,${ARCHIVE_PICTURE}">`));
  const frame = /<iframe src="(data:text\/html;charset=utf-8;base64,[^"]+)">/.exec(page)?.[1];
  assert.equal(decoded(frame!), "<html><body><p>Frame text</p></body></html>");
});

test("the page keeps a link whose address only starts like a stored part, and drops a <link> to the web", () => {
  const page = mhtmlPage(Buffer.from(sampleArchive()))!;
  assert.ok(page.includes(`<a href="https://broker.example/statements/2026-10">Open</a>`), "the frame's address https://broker.example/ is a prefix of this link");
  assert.doesNotMatch(page, /preconnect|fp\.broker\.example/);
  assert.ok(page.includes(`<img src="https://cdn.broker.example/not-kept.png">`), "a picture the archive does not hold keeps its address for the caller's policy to block");
});

test("a file that is not an archive of a page gives no page", () => {
  assert.equal(mhtmlPage(Buffer.from("From: <Saved by Blink>\r\n")), undefined);
  assert.equal(mhtmlPage(Buffer.from("not an archive")), undefined);
});

const SHOP = "https://shop.example/";

function html(body: string, location = SHOP, id?: string): StoredFile {
  return { type: "text/html", location, ...(id ? { id } : {}), body };
}

function css(location: string, body: string): StoredFile {
  return { type: "text/css", location, body };
}

function png(location: string, body: string): StoredFile {
  return { type: "image/png", location, body };
}

const PAGES_ON_MAIN: { title: string; files: StoredFile[]; page: string }[] = [
  {
    title: "a page holds its stylesheet, its picture and its frame as data URIs, and the stylesheet holds its picture",
    files: [
      html(`<link rel="stylesheet" href="https://shop.example/a.css"><img src="https://shop.example/a.png"><iframe src="https://shop.example/frame"></iframe>`),
      css("https://shop.example/a.css", "b{background:url(https://shop.example/a.png)}"),
      png("https://shop.example/a.png", "A"),
      html("<p>frame</p>", "https://shop.example/frame"),
    ],
    page: `<link rel="stylesheet" href="data:text/css;charset=utf-8;base64,YntiYWNrZ3JvdW5kOnVybChkYXRhOmltYWdlL3BuZztiYXNlNjQsUVE9PSl9"><img src="data:image/png;base64,QQ=="><iframe src="data:text/html;charset=utf-8;base64,PHA+ZnJhbWU8L3A+"></iframe>`,
  },
  {
    title: "a name is replaced in double quotes, in single quotes, in &quot; and in url(), and nowhere else",
    files: [
      html(`<img src="https://shop.example/a.png"><img src='https://shop.example/a.png'><i style="background:url(&quot;https://shop.example/a.png&quot;)"></i><i style="background:url(https://shop.example/a.png)"></i><i style="background:url( https://shop.example/a.png )"></i><a href=https://shop.example/a.png>https://shop.example/a.png</a>`),
      png("https://shop.example/a.png", "A"),
    ],
    page: `<img src="data:image/png;base64,QQ=="><img src='data:image/png;base64,QQ=='><i style="background:url(&quot;data:image/png;base64,QQ==&quot;)"></i><i style="background:url(data:image/png;base64,QQ==)"></i><i style="background:url( https://shop.example/a.png )"></i><a href=https://shop.example/a.png>https://shop.example/a.png</a>`,
  },
  {
    title: "of two files with one name, the one stored first fills every reference",
    files: [
      html(`<img src="https://shop.example/a.png"><img src='https://shop.example/a.png'><i style="background:url(https://shop.example/a.png)"></i>`),
      png("https://shop.example/a.png", "first"),
      png("https://shop.example/a.png", "second"),
    ],
    page: `<img src="data:image/png;base64,Zmlyc3Q="><img src='data:image/png;base64,Zmlyc3Q='><i style="background:url(data:image/png;base64,Zmlyc3Q=)"></i>`,
  },
  {
    title: "a frame stored under the page's own name is written into the page, and its own reference to that name stays",
    files: [
      html(`<iframe src="https://shop.example/"></iframe><img src="https://shop.example/a.png">`),
      html(`<p>frame</p><iframe src="https://shop.example/"></iframe>`),
      png("https://shop.example/a.png", "A"),
    ],
    page: `<iframe src="data:text/html;charset=utf-8;base64,PHA+ZnJhbWU8L3A+PGlmcmFtZSBzcmM9Imh0dHBzOi8vc2hvcC5leGFtcGxlLyI+PC9pZnJhbWU+"></iframe><img src="data:image/png;base64,QQ==">`,
  },
  {
    title: "a name that another name starts with fills only its own references",
    files: [
      html(`<img src="https://shop.example/a"><img src="https://shop.example/a.png"><img src="https://shop.example/a.png?v=2"><i style="background:url(https://shop.example/a.png?v=2)"></i><i style="background:url(https://shop.example/a)"></i>`),
      png("https://shop.example/a", "short"),
      png("https://shop.example/a.png", "middle"),
      png("https://shop.example/a.png?v=2", "long"),
    ],
    page: `<img src="data:image/png;base64,c2hvcnQ="><img src="data:image/png;base64,bWlkZGxl"><img src="data:image/png;base64,bG9uZw=="><i style="background:url(data:image/png;base64,bG9uZw==)"></i><i style="background:url(data:image/png;base64,c2hvcnQ=)"></i>`,
  },
  {
    title: "a name with & is replaced where the page spells it & and where it spells it &amp;",
    files: [
      html(`<img src="https://shop.example/i?a=1&amp;b=2"><img src="https://shop.example/i?a=1&b=2"><link rel="stylesheet" href="https://shop.example/s.css?x=1&amp;y=2"><img src="https://shop.example/i?a=1&amp;amp;b=2">`),
      css("https://shop.example/s.css?x=1&y=2", "b{background:url(https://shop.example/i?a=1&b=2)}"),
      png("https://shop.example/i?a=1&b=2", "A"),
    ],
    page: `<img src="data:image/png;base64,QQ=="><img src="data:image/png;base64,QQ=="><link rel="stylesheet" href="data:text/css;charset=utf-8;base64,YntiYWNrZ3JvdW5kOnVybChkYXRhOmltYWdlL3BuZztiYXNlNjQsUVE9PSl9"><img src="https://shop.example/i?a=1&amp;amp;b=2">`,
  },
  {
    title: "of a name with &amp; and the same name with &, the one stored first fills the reference both can spell: &amp; first",
    files: [
      html(`<img src="https://shop.example/j?a&amp;b"><img src="https://shop.example/j?a&b"><img src="https://shop.example/j?a&amp;amp;b">`),
      png("https://shop.example/j?a&amp;b", "one"),
      png("https://shop.example/j?a&b", "two"),
    ],
    page: `<img src="data:image/png;base64,b25l"><img src="data:image/png;base64,dHdv"><img src="data:image/png;base64,b25l">`,
  },
  {
    title: "of a name with &amp; and the same name with &, the one stored first fills the reference both can spell: & first",
    files: [
      html(`<img src="https://shop.example/j?a&amp;b"><img src="https://shop.example/j?a&b"><img src="https://shop.example/j?a&amp;amp;b">`),
      png("https://shop.example/j?a&b", "two"),
      png("https://shop.example/j?a&amp;b", "one"),
    ],
    page: `<img src="data:image/png;base64,dHdv"><img src="data:image/png;base64,dHdv"><img src="data:image/png;base64,b25l">`,
  },
  {
    title: "a file is found by its content id and by its address",
    files: [
      html(`<link rel="stylesheet" href="cid:css-1@mhtml.blink"><iframe src="cid:frame-A@mhtml.blink"></iframe><img src="cid:img@shop">`, "https://shop.example/", "frame-MAIN@mhtml.blink"),
      { type: "text/css", id: "css-1@mhtml.blink", body: "b{background:url(cid:img@shop)}" },
      { type: "text/html", id: "frame-A@mhtml.blink", location: "https://shop.example/frame", body: `<img src="cid:img@shop"><img src="https://shop.example/p.png">` },
      { type: "image/png", id: "img@shop", location: "https://shop.example/p.png", body: "A" },
    ],
    page: `<link rel="stylesheet" href="data:text/css;charset=utf-8;base64,YntiYWNrZ3JvdW5kOnVybChkYXRhOmltYWdlL3BuZztiYXNlNjQsUVE9PSl9"><iframe src="data:text/html;charset=utf-8;base64,PGltZyBzcmM9ImRhdGE6aW1hZ2UvcG5nO2Jhc2U2NCxRUT09Ij48aW1nIHNyYz0iZGF0YTppbWFnZS9wbmc7YmFzZTY0LFFRPT0iPg=="></iframe><img src="data:image/png;base64,QQ==">`,
  },
  {
    title: "a frame inside a frame is written inside it, and a frame keeps its references to itself and to the frames that hold it",
    files: [
      html(`<iframe src="cid:f1"></iframe>`),
      html(`<iframe src="cid:f2"></iframe><img src="https://shop.example/a.png">`, "https://shop.example/1", "f1"),
      html(`<img src="https://shop.example/a.png"><iframe src="https://shop.example/"></iframe><iframe src="cid:f1"></iframe><iframe src="cid:f2"></iframe>`, "https://shop.example/2", "f2"),
      png("https://shop.example/a.png", "A"),
    ],
    page: `<iframe src="data:text/html;charset=utf-8;base64,PGlmcmFtZSBzcmM9ImRhdGE6dGV4dC9odG1sO2NoYXJzZXQ9dXRmLTg7YmFzZTY0LFBHbHRaeUJ6Y21NOUltUmhkR0U2YVcxaFoyVXZjRzVuTzJKaGMyVTJOQ3hSVVQwOUlqNDhhV1p5WVcxbElITnlZejBpYUhSMGNITTZMeTl6YUc5d0xtVjRZVzF3YkdVdklqNDhMMmxtY21GdFpUNDhhV1p5WVcxbElITnlZejBpWTJsa09tWXhJajQ4TDJsbWNtRnRaVDQ4YVdaeVlXMWxJSE55WXowaVkybGtPbVl5SWo0OEwybG1jbUZ0WlQ0PSI+PC9pZnJhbWU+PGltZyBzcmM9ImRhdGE6aW1hZ2UvcG5nO2Jhc2U2NCxRUT09Ij4="></iframe>`,
  },
  {
    title: "a stylesheet that imports itself keeps that import, and one imported by a stylesheet it imports is not written into itself",
    files: [
      html(`<link rel="stylesheet" href="https://shop.example/s.css">`),
      css("https://shop.example/s.css", `@import url(https://shop.example/s.css);@import "https://shop.example/t.css";`),
      css("https://shop.example/t.css", "@import url(https://shop.example/s.css);@import url(https://shop.example/t.css);b{}"),
    ],
    page: `<link rel="stylesheet" href="data:text/css;charset=utf-8;base64,QGltcG9ydCB1cmwoaHR0cHM6Ly9zaG9wLmV4YW1wbGUvcy5jc3MpO0BpbXBvcnQgImRhdGE6dGV4dC9jc3M7Y2hhcnNldD11dGYtODtiYXNlNjQsUUdsdGNHOXlkQ0IxY213b2FIUjBjSE02THk5emFHOXdMbVY0WVcxd2JHVXZjeTVqYzNNcE8wQnBiWEJ2Y25RZ2RYSnNLR2gwZEhCek9pOHZjMmh2Y0M1bGVHRnRjR3hsTDNRdVkzTnpLVHRpZTMwPSI7">`,
  },
  {
    title: "two names that share one quote mark are both replaced",
    files: [
      html(`<p a='https://shop.example/a.png'https://shop.example/b.png'><p b="https://shop.example/a.png"https://shop.example/b.png"><p style="c:url(&quot;https://shop.example/a.png&quot;https://shop.example/b.png&quot;)"><p style="d:url(https://shop.example/a.png)url(https://shop.example/b.png)">`),
      png("https://shop.example/a.png", "A"),
      png("https://shop.example/b.png", "B"),
    ],
    page: `<p a='data:image/png;base64,QQ=='data:image/png;base64,Qg=='><p b="data:image/png;base64,QQ=="data:image/png;base64,Qg=="><p style="c:url(&quot;data:image/png;base64,QQ==&quot;data:image/png;base64,Qg==&quot;)"><p style="d:url(data:image/png;base64,QQ==)url(data:image/png;base64,Qg==)">`,
  },
  {
    title: "one name three times in a row, each sharing a quote mark with the next, is replaced the first and third time",
    files: [
      html("<p a='https://shop.example/a.png'https://shop.example/a.png'https://shop.example/a.png'>"),
      png("https://shop.example/a.png", "A"),
    ],
    page: "<p a='data:image/png;base64,QQ=='https://shop.example/a.png'data:image/png;base64,QQ=='>",
  },
  {
    title: "one name three times in a row sharing quote marks, stored twice: the second file fills the middle one",
    files: [
      html(`<p a="https://shop.example/a.png"https://shop.example/a.png"https://shop.example/a.png"><p b='https://shop.example/a.png'https://shop.example/b.png'https://shop.example/a.png'https://shop.example/a.png'>`),
      png("https://shop.example/a.png", "first"),
      png("https://shop.example/a.png", "second"),
      png("https://shop.example/a.png", "third"),
      png("https://shop.example/b.png", "B"),
    ],
    page: `<p a="data:image/png;base64,Zmlyc3Q="data:image/png;base64,c2Vjb25k"data:image/png;base64,Zmlyc3Q="><p b='data:image/png;base64,Zmlyc3Q='data:image/png;base64,Qg=='data:image/png;base64,Zmlyc3Q='data:image/png;base64,c2Vjb25k'>`,
  },
  {
    title: "a reference after a quote that never closes is still replaced",
    files: [
      html(`<p title="oops><img src="https://shop.example/a.png"><i x='(https://shop.example/a.png'>(https://shop.example/a.png</i>"https://shop.example/a.png"`),
      png("https://shop.example/a.png", "A"),
    ],
    page: `<p title="oops><img src="data:image/png;base64,QQ=="><i x='(https://shop.example/a.png'>(https://shop.example/a.png</i>"data:image/png;base64,QQ=="`,
  },
  {
    title: "a link to the web is dropped, and a link to a stored stylesheet is kept",
    files: [
      html(`<link rel="stylesheet" href="https://shop.example/gone.css"><link rel="stylesheet" href="https://shop.example/kept.css"><link rel="preconnect" href="https://fonts.example/">`),
      css("https://shop.example/kept.css", "b{}"),
    ],
    page: `<link rel="stylesheet" href="data:text/css;charset=utf-8;base64,Ynt9">`,
  },
  {
    title: "a name with parentheses is replaced in url() and in quotes",
    files: [
      html(`<style>b{background:url(https://shop.example/foo(bar).png)}i{background:url("https://shop.example/foo(bar).png")}</style><img src="https://shop.example/foo(bar).png"><i style="background:url(https://shop.example/a(1)(2).png)">`),
      png("https://shop.example/foo(bar).png", "A"),
      png("https://shop.example/a(1)(2).png", "B"),
    ],
    page: `<style>b{background:url(data:image/png;base64,QQ==)}i{background:url("data:image/png;base64,QQ==")}</style><img src="data:image/png;base64,QQ=="><i style="background:url(data:image/png;base64,Qg==)">`,
  },
  {
    title: "of a name and a longer name that holds it in parentheses, the one stored first is replaced: short first",
    files: [
      html(`<style>b{background:url(https://shop.example/foo(bar).png)}</style><img src="bar">`),
      png("bar", "short"),
      png("https://shop.example/foo(bar).png", "long"),
    ],
    page: `<style>b{background:url(https://shop.example/foo(data:image/png;base64,c2hvcnQ=).png)}</style><img src="data:image/png;base64,c2hvcnQ=">`,
  },
  {
    title: "of a name and a longer name that holds it in parentheses, the one stored first is replaced: long first",
    files: [
      html(`<style>b{background:url(https://shop.example/foo(bar).png)}</style><img src="bar">`),
      png("https://shop.example/foo(bar).png", "long"),
      png("bar", "short"),
    ],
    page: `<style>b{background:url(data:image/png;base64,bG9uZw==)}</style><img src="data:image/png;base64,c2hvcnQ=">`,
  },
  {
    title: "a name with an apostrophe is replaced in single and in double quotes",
    files: [
      html(`<img src='https://shop.example/it's.png'><img src="https://shop.example/it's.png"><i style="background:url('https://shop.example/it's.png')">`),
      png("https://shop.example/it's.png", "A"),
    ],
    page: `<img src='data:image/png;base64,QQ=='><img src="data:image/png;base64,QQ=="><i style="background:url('data:image/png;base64,QQ==')">`,
  },
  {
    title: "of a name and a longer name that holds it in quotes, the one stored first is replaced: short first",
    files: [
      html(`<i style='background:url("a")'>`),
      png("a", "short"),
      png(`"a"`, "long"),
    ],
    page: `<i style='background:url("data:image/png;base64,c2hvcnQ=")'>`,
  },
  {
    title: "of a name and a longer name that holds it in quotes, the one stored first is replaced: long first",
    files: [
      html(`<i style='background:url("a")'>`),
      png(`"a"`, "long"),
      png("a", "short"),
    ],
    page: "<i style='background:url(data:image/png;base64,bG9uZw==)'>",
  },
  {
    title: "a name that is the data URI written for an earlier file is then replaced by its own file",
    files: [
      html(`<img src="https://shop.example/a.png">`),
      png("https://shop.example/a.png", "A"),
      png("data:image/png;base64,QQ==", "second"),
    ],
    page: `<img src="data:image/png;base64,c2Vjb25k">`,
  },
  {
    title: "a quote mark in a file's type can close a later reference",
    files: [
      html("<img src='https://shop.example/a.png'>"),
      { type: "image/x'y", location: "https://shop.example/a.png", body: "A" },
      png("data:image/x", "second"),
    ],
    page: "<img src='data:image/png;base64,c2Vjb25k'y;base64,QQ=='>",
  },
  {
    title: "a type that ends in &quot can open a later reference",
    files: [
      html(`<i style="b:url(&quot;https://shop.example/a.png&quot;)">`),
      { type: "image/x&quot", location: "https://shop.example/a.png", body: "A" },
      png("base64,QQ==", "second"),
    ],
    page: `<i style="b:url(&quot;data:image/x&quot;data:image/png;base64,c2Vjb25k&quot;)">`,
  },
];

for (const { title, files, page } of PAGES_ON_MAIN) {
  test(title, () => {
    assert.equal(mhtmlPage(archive(files)), page);
    assert.equal(pageOnMain(archive(files)), page, "the function kept from main gives this page too");
  });
}

function seeded(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return Math.floor(state / 4294967296 * below);
  };
}

function madeUpArchive(below: (limit: number) => number): Buffer {
  const pick = <T>(from: readonly T[]): T => from[below(from.length)]!;
  const plain = ["a", "b", "ab", "/", ".", "?", "&", "&amp;", "cid:", "=", "x.png"];
  const tokens = below(5) < 3 ? plain : [...plain, "(", ")", "'", '"', "&quot;", " "];
  const marks = ['"', "'", "(", ")", "&quot;"];
  const count = 2 + below(5);
  const names = Array.from({ length: count }, () => Array.from({ length: 1 + below(4) }, () => pick(tokens)).join(""));
  if (below(10) < 3) names[1 + below(count - 1)] = pick(names);
  if (below(10) < 1) names[count - 1] = `data:image/png;base64,${Buffer.from("picture 1").toString("base64")}`;
  const text = (): string => Array.from({ length: 3 + below(28) }, () => {
    const kind = below(20);
    if (kind < 7) return pick([...marks, "&amp;", "&", " ", "url", "=", "<", ">", ";"]);
    if (kind < 9) return pick(names).replace(/&/g, "&amp;");
    if (kind < 12) {
      const mark = pick(marks);
      return `${mark}${pick(names)}${mark}${pick(names)}${mark}${pick(names)}${mark}`;
    }
    return pick(names);
  }).join("");
  return archive(names.map((name, index) => {
    const type = index === 0 ? "text/html" : pick(["text/html", "text/css", "image/png", "image/png"]);
    return {
      type,
      ...(below(10) < 9 ? { location: name } : {}),
      ...(below(4) < 1 ? { id: `id${below(4)}` } : {}),
      body: type.startsWith("text/") ? text() : `picture ${index}`,
    };
  }));
}

test("20,000 made-up archives give the page the function kept from main gives", () => {
  const below = seeded(2108);
  for (let made = 0; made < 20_000; made++) {
    const saved = madeUpArchive(below);
    assert.equal(mhtmlPage(saved), pageOnMain(saved), saved.toString());
  }
});
