// Dev only: what cheerio and its selector packages get as "domutils" (the e2e tooling, through
// webdriverio; see "overrides" in package.json). Every domutils before 4.1.0 has security advisories,
// but domutils 4 no longer re-exports domhandler's isTag, which cheerio-select 2.1.0 (the latest) and
// css-select 5 (the newest it works with) still take from domutils. This is domutils 4 plus that export.
// Remove this package, its devDependency and the cheerio overrides once cheerio's selector packages
// work with domutils 4 by themselves.
export * from "domutils-upstream";
export { isTag } from "domhandler";
