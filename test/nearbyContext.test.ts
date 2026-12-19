import { test } from "node:test";
import * as assert from "node:assert/strict";
import { findNearbyContext } from "../src/modules/context/nearbyContext";

test("findNearbyContext returns text before and after the selection", () => {
  const nearby = findNearbyContext({
    fullText: "Introduction. The selected claim is here. Discussion follows.",
    selectedText: "The selected claim is here.",
    radius: 100,
  });

  assert.equal(
    nearby,
    "Before selection: Introduction.\nAfter selection: Discussion follows.",
  );
});

test("findNearbyContext matches selection across whitespace differences", () => {
  assert.equal(
    findNearbyContext({
      fullText: "Before\nThe   selected\tclaim\nAfter",
      selectedText: "The selected claim",
      radius: 100,
    }),
    "Before selection: Before\nAfter selection: After",
  );
});

test("findNearbyContext returns the available side at a document boundary", () => {
  assert.equal(
    findNearbyContext({
      fullText: "Selected text. The remainder.",
      selectedText: "Selected text.",
      radius: 100,
    }),
    "After selection: The remainder.",
  );
});

test("findNearbyContext returns undefined when the selection is absent", () => {
  assert.equal(
    findNearbyContext({
      fullText: "A different paper body.",
      selectedText: "Missing selection",
    }),
    undefined,
  );
});

test("findNearbyContext never repeats the selected text", () => {
  const selectedText = "unique selected passage";
  const nearby = findNearbyContext({
    fullText: `before ${selectedText} after`,
    selectedText,
    radius: 100,
  });

  assert.doesNotMatch(nearby || "", /unique selected passage/);
});

test("findNearbyContext preserves source offsets when case folding expands", () => {
  assert.equal(
    findNearbyContext({
      fullText: "İİİİİİİİİİ before **TARGET** after",
      selectedText: "target",
      radius: 12,
    }),
    "Before selection: İİ before **\nAfter selection: ** after",
  );
});

test("findNearbyContext prefers the occurrence nearest the current page marker", () => {
  const nearby = findNearbyContext({
    fullText:
      "first before repeated phrase first after\n\n<!-- page 2 -->\n\nsecond before repeated phrase second after",
    selectedText: "repeated phrase",
    pageIndex: 1,
    radius: 20,
  });
  assert.match(nearby || "", /second before/);
  assert.match(nearby || "", /second after/);
  assert.doesNotMatch(nearby || "", /first before/);
});

test("single symbols match complete, case-sensitive identifiers without cutting surrogate pairs", () => {
  for (const selectedText of ["T", "Δ", "𝑋"]) {
    const fullText = `Test the trained model. Δx is a change. t ≠ δ. ${selectedText} is the variable.`;
    assert.equal(
      findNearbyContext({ fullText, selectedText }),
      "Before selection: Test the trained model. Δx is a change. t ≠ δ.\nAfter selection: is the variable.",
    );
  }
});

test("matching does not discard mathematical operators or require spaces around CJK", () => {
  for (const selectedText of ["a > b", "a * b", "확률"]) {
    assert.equal(
      findNearbyContext({
        fullText: `a b 이전${selectedText}다음`,
        selectedText,
      }),
      "Before selection: a b 이전\nAfter selection: 다음",
    );
  }
});

test("PDF extraction spacing around comparisons cannot change which expression is selected", () => {
  for (const selectedText of ["α>0", "α > 0", "α> 0"]) {
    assert.equal(
      findNearbyContext({ fullText: "Before α >0 after.", selectedText }),
      "Before selection: Before\nAfter selection: after.",
    );
    assert.equal(
      findNearbyContext({ fullText: "α>0 first. α > 0 second.", selectedText }),
      undefined,
    );
    assert.equal(
      findNearbyContext({ fullText: "α >= 0 here.", selectedText }),
      undefined,
    );
  }
  for (const selectedText of [">", "=", "<", "α >"])
    assert.equal(
      findNearbyContext({ fullText: "α >= 0, β <= 1, a -> b", selectedText }),
      undefined,
    );
  assert.equal(
    findNearbyContext({
      fullText: "Before α >= 0, β > 0 here.",
      selectedText: ">",
    }),
    "Before selection: Before α >= 0, β\nAfter selection: 0 here.",
  );
});

test("a discretionary hyphen may be absent from the selection, a real minus may not", () => {
  assert.equal(
    findNearbyContext({
      fullText: "An extracted coeffi\u00adcient here.",
      selectedText: "coefficient",
    }),
    "Before selection: An extracted\nAfter selection: here.",
  );
  assert.equal(
    findNearbyContext({
      fullText: "An extracted coeffi-cient here.",
      selectedText: "coefficient",
    }),
    undefined,
  );
});

test("ambiguous and wrong-page selections never inherit another passage's context", () => {
  const fullText =
    "<!-- page 1 -->\nT means time. T varies.\n<!-- page 2 -->\nT means temperature.\n<!-- page 3 -->\nU varies.";
  for (const pageIndex of [0, 2, 3])
    assert.equal(
      findNearbyContext({ fullText, selectedText: "T", pageIndex }),
      undefined,
    );
  assert.equal(
    findNearbyContext({ fullText, selectedText: "T", pageIndex: 1 }),
    "After selection: means temperature.",
  );
});

test("form feeds and a first page with no marker partition nearby text", () => {
  for (const separator of ["\f", "\n<!-- page 2 -->\n"]) {
    const fullText = `T is time.${separator}T is temperature.`;
    assert.equal(
      findNearbyContext({ fullText, selectedText: "T", pageIndex: 0 }),
      "After selection: is time.",
    );
    assert.equal(
      findNearbyContext({ fullText, selectedText: "T", pageIndex: 1 }),
      "After selection: is temperature.",
    );
    assert.equal(findNearbyContext({ fullText, selectedText: "T" }), undefined);
    assert.equal(findNearbyContext({ fullText, selectedText: "2" }), undefined);
  }
});
