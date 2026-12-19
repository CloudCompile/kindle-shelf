import { test } from "node:test";
import assert from "node:assert/strict";
import { bookPath, bookUrl, catalogUrl, megabytes, parseCatalog, pathsFor, pending } from "../src/catalog.ts";

const raw = {
  base: "/library",
  series: [
    { key: "neko-to-koi", title: "I Know Nothing of Love Next Door to the Cat", romaji: "Tonari no Neko to Koi Shirazu", books: [{ name: "Tonari no Neko - v01.mobi", size: 1048576 }] },
    { key: "bad", title: "No books", books: [] },
  ],
};

test("a catalog keeps only series that carry books", () => {
  const catalog = parseCatalog(raw, "https://kindle.example/library");
  assert.equal(catalog.series.length, 1);
  assert.equal(catalog.series[0].key, "neko-to-koi");
  assert.equal(catalog.series[0].books[0].size, 1048576);
});

test("a catalog without series is an error, not an empty shelf", () => {
  assert.throws(() => parseCatalog({}, "x"), /no series list/);
  assert.throws(() => parseCatalog({ series: [] }, "x"), /no series at/);
});

test("urls are built from the base without doubling slashes", () => {
  assert.equal(catalogUrl("https://k/library/"), "https://k/library/catalog");
  assert.equal(bookUrl("https://k/library", "a b", "c d.mobi"), "https://k/library/book/a%20b/c%20d.mobi");
});

test("book paths drop the characters a Kindle filesystem rejects", () => {
  assert.equal(bookPath("documents", "A: B?.mobi"), "documents/A- B-.mobi");
  assert.equal(bookPath("/", "x.mobi"), "x.mobi");
});

test("books already on the device at the same size are skipped", () => {
  const catalog = parseCatalog(raw, "x");
  const existing = new Map([["documents/Tonari no Neko - v01.mobi", 1048576]]);
  assert.equal(pending(catalog, existing, "documents").length, 0);
  assert.equal(pending(catalog, new Map(), "documents").length, 1);
  assert.equal(pending(catalog, new Map([["documents/Tonari no Neko - v01.mobi", 12]]), "documents").length, 1);
});

test("sizes read the way a person reads them", () => {
  assert.equal(megabytes(1048576), "1 MB");
  assert.equal(megabytes(1610612736), "1.50 GB");
});

test("selections map onto the paths the device stores", () => {
  const catalog = parseCatalog(raw, "x");
  const paths = pathsFor(catalog.series[0].books.map((book) => ({ book })), "documents");
  assert.deepEqual(paths, ["documents/Tonari no Neko - v01.mobi"]);
});

test("a romaji subtitle is kept only when it adds something", () => {
  const catalog = parseCatalog(raw, "x");
  assert.equal(catalog.series[0].romaji, "Tonari no Neko to Koi Shirazu");
  const same = parseCatalog({ series: [{ key: "k", title: "Same", romaji: "Same", books: [{ name: "a.mobi", size: 1 }] }] }, "x");
  assert.equal(same.series[0].romaji, null);
});
