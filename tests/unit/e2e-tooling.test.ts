import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

// cheerio (webdriverio's getHTML) runs on newer parser packages than it declares: see "overrides" in
// package.json and scripts/patch-domutils.mjs. Load it from webdriverio, the way webdriverio does.
describe("cheerio with the overridden parser packages", () => {
  it("parses, selects and serializes", async () => {
    const fromWebdriverio = createRequire(createRequire(import.meta.url).resolve("webdriverio"));
    const { load } = await import(/* @vite-ignore */ pathToFileURL(fromWebdriverio.resolve("cheerio")).href);
    const $ = load('<div data-id="a"><p>one &amp; <b>two</b></p><!--c--><ul><li>1</li><li>2</li><li>3</li></ul></div>');

    expect($("li:first").text()).toBe("1");
    expect($("li:eq(1), li:last").text()).toBe("23");
    expect($('[data-id="a"] p:contains("two") + ul > li:nth-child(2n+1)').text()).toBe("13");
    expect($("div:has(ul) li:not(:first-child)").length).toBe(2);
    expect($("p").text()).toBe("one & two");

    $('[data-id="a"]').contents().each((_: number, node: { type: string }) => {
      if (node.type === "comment") $(node).remove();
    });
    $("ul").remove();
    $("div").append("<i>x</i>");
    expect($("body").html()).toBe('<div data-id="a"><p>one &amp; <b>two</b></p><i>x</i></div>');
  });
});
