import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  LORE_SYSTEM_PROMPT,
  buildReviewPrompt,
  chunkSource,
  estimateLength,
} from "./ask-postman-lore-review.mjs";


function isWellFormedUtf16(value) {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false
      index += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false
    }
  }
  return true
}

function makeSource(content) {
  return {
    path: "src/example.ts",
    title: "src/example.ts",
    size: Buffer.byteLength(content, "utf8"),
    content,
  };
}

describe("chunkSource prompt accounting", () => {
  it("estimates the system prompt, raw front matter, wrapper, and delivered content", () => {
    const source = makeSource(Array.from({ length: 80 }, (_, index) => `const value${index} = ${index};`).join("\n"));
    const chunks = chunkSource(source, 800);

    assert.ok(chunks.length > 1);
    for (const chunk of chunks) {
      const prompt = buildReviewPrompt(LORE_SYSTEM_PROMPT, source, chunk);
      const expectedEstimate =
        estimateLength(`${LORE_SYSTEM_PROMPT}\n\n`) +
        estimateLength(`${prompt.split(`${LORE_SYSTEM_PROMPT}\n\n`)[1].split("### src/example.ts")[0]}`) +
        estimateLength(`### src/example.ts${prompt.split("### src/example.ts")[1]}`) +
        200;

      assert.equal(chunk.estimatedTokens, expectedEstimate);
      assert.ok(chunk.estimatedTokens <= 800);
      assert.ok(prompt.includes(`raw source lines: ${source.content.split("\n").length}`));
      assert.ok(prompt.includes(`raw source characters: ${source.content.length}`));
    }
  });

  it("distinguishes raw source size from delivered chunk size", () => {
    const content = Array.from({ length: 100 }, (_, index) => `export const entry${index} = "${index}";`).join("\n");
    const chunks = chunkSource(makeSource(content), 800);

    assert.ok(chunks.length > 1);
    assert.ok(chunks.some((chunk) => chunk.charCount < chunk.sourceCharCount));
    for (const chunk of chunks) {
      assert.equal(chunk.sourceCharCount, content.length);
      assert.equal(chunk.sourceLineCount, 100);
      assert.equal(chunk.charCount, chunk.content.length);
      assert.equal(chunk.lineCount, chunk.content.split("\n").length);
    }
  });

  it("keeps long-line pieces within the full prompt budget", () => {
    const source = makeSource(`const payload = "${"x".repeat(5000)}";`);
    const chunks = chunkSource(source, 800);

    assert.ok(chunks.length > 1);
    assert.equal(chunks.map((chunk) => chunk.content).join(""), source.content);
    for (const chunk of chunks) {
      assert.ok(chunk.estimatedTokens <= 800);
      assert.deepEqual(chunk.sourceLineRange, { start: 1, end: 1 });
      assert.equal(chunk.sourceCharCount, source.content.length);
    }
  });

  it("keeps Unicode surrogate pairs intact in every long-line chunk", () => {
    const content = "🫘".repeat(4000)
    const source = makeSource(content)
    const chunks = chunkSource(source, 800)

    assert.ok(chunks.length > 1)
    assert.equal(chunks.map(chunk => chunk.content).join(""), content)
    for (const chunk of chunks) {
      assert.ok(isWellFormedUtf16(chunk.content), "each delivered chunk must contain well-formed UTF-16")
      assert.ok(chunk.estimatedTokens <= 800)
    }
  })
});
