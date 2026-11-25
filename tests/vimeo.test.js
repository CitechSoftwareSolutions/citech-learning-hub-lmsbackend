/**
 * Unit tests for pulling the Vimeo video ID out of pasted links (no database needed).
 *   npm run test:vimeo
 */
const assert = require("assert");
const { parseVimeoVideoId } = require("../src/utils/vimeo");

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log("  ok  -", name);
  } catch (e) {
    failed++;
    console.log("  FAIL-", name, "\n       ", e.message);
  }
}

console.log("Vimeo video ID extraction");

test("the share link (with its settings) gives just the ID", () => {
  assert.strictEqual(parseVimeoVideoId("https://vimeo.com/1012345678?share=copy&fl=sv&fe=ci"), "1012345678");
  assert.strictEqual(parseVimeoVideoId("https://vimeo.com/123456789?share=copy"), "123456789");
  assert.strictEqual(parseVimeoVideoId("https://vimeo.com/123456789"), "123456789");
  assert.strictEqual(parseVimeoVideoId("https://vimeo.com/123456789/"), "123456789");
});

test("other ways Vimeo shows a video all give the same ID", () => {
  const same = [
    "https://vimeo.com/123456789/abcdef1234", // unlisted
    "https://vimeo.com/123456789/abcdef1234?share=copy",
    "https://player.vimeo.com/video/123456789",
    "https://player.vimeo.com/video/123456789?h=abcdef1234&badge=0",
    "https://www.vimeo.com/123456789",
    "http://vimeo.com/123456789",
    "vimeo.com/123456789",
    "www.vimeo.com/123456789?share=copy",
    "https://vimeo.com/channels/staffpicks/123456789",
    "https://vimeo.com/groups/mygroup/videos/123456789",
    "https://vimeo.com/manage/videos/123456789",
    "https://vimeo.com/manage/videos/123456789/settings",
    "https://vimeo.com/showcase/8888888/video/123456789",
    "  https://vimeo.com/123456789?share=copy  ",
    "123456789",
    123456789,
  ];
  for (const input of same) assert.strictEqual(parseVimeoVideoId(input), "123456789", String(input));
});

test("an unlisted hash made only of digits is never mistaken for the ID", () => {
  assert.strictEqual(parseVimeoVideoId("https://vimeo.com/123456789/1234567890"), "123456789");
});

test("a folder or showcase page is not a video", () => {
  assert.strictEqual(parseVimeoVideoId("https://vimeo.com/manage/folders/1234567"), null);
  assert.strictEqual(parseVimeoVideoId("https://vimeo.com/showcase/8888888"), null);
  assert.strictEqual(parseVimeoVideoId("https://vimeo.com/user12345678"), null);
  assert.strictEqual(parseVimeoVideoId("https://vimeo.com/"), null);
});

test("other sites and look-alike hosts are refused, even with a number in the path", () => {
  for (const input of [
    "https://youtube.com/watch?v=123456789",
    "https://example.com/123456789",
    "https://vimeo.com.evil.com/123456789",
    "https://evilvimeo.com/123456789",
    "https://notvimeo.com/video/123456789",
    "ftp://vimeo.com/123456789",
    "javascript:alert(1)",
  ]) {
    assert.strictEqual(parseVimeoVideoId(input), null, input);
  }
});

test("empty, missing, non-numeric or wrongly sized values give nothing", () => {
  for (const input of [undefined, null, "", "   ", "abc", "12345", "1234567890123456", "12 34 56", "-123456789", "123456789.5", {}, []]) {
    assert.strictEqual(parseVimeoVideoId(input), null, JSON.stringify(input));
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
