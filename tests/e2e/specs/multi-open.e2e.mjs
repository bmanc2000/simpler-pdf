import assert from "node:assert/strict";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { browser } from "@wdio/globals";
import { fixture, launch, startSecondInstance, tabLabels, waitForTabs } from "../helpers/index.mjs";

describe("opening several files at once", () => {
  let dir;

  before(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "simpler-pdf-multi-"));
  });

  after(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  // Explorer opens a multi-selection by starting the app once per file, nearly at once
  // (or once with several files). All of them must end up as tabs in the one window,
  // and every extra launch must hand its files over and exit cleanly.
  it("launches running in parallel open every file as a tab in one window", async () => {
    const names = ["one.pdf", "two.pdf", "three.pdf", "four.pdf", "five.pdf", "six.pdf"];
    await Promise.all(names.map((name, i) => copyFile(fixture(i % 2 ? "second.pdf" : "sample.pdf"), path.join(dir, name))));
    const files = names.map((name) => path.join(dir, name));

    await launch();
    // Four launches with one file each, and one with two, all at the same time.
    const launches = [...files.slice(0, 4).map((file) => [file]), files.slice(4)];
    const codes = await Promise.all(launches.map((args) => startSecondInstance(args)));
    assert.deepEqual(codes, launches.map(() => 0), "every extra launch exits with 0");

    await waitForTabs(names.length);
    assert.deepEqual([...(await tabLabels())].sort(), [...names].sort());
    assert.equal((await browser.getWindowHandles()).length, 1, "one window");
  });
});
