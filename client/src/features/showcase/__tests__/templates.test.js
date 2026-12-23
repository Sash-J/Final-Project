import { BLOCK_TYPES, TEMPLATES, cleanBlocks, emptyBlock, slugify, templateById } from "../templates";

test("three templates, each with a starter outline built from known block types", () => {
  expect(TEMPLATES.map((t) => t.id)).toEqual(["cinematic", "editorial", "journal"]);
  const known = BLOCK_TYPES.map((b) => b.type);
  TEMPLATES.forEach((t) => {
    expect(t.starter.length).toBeGreaterThan(0);
    t.starter.forEach((b) => expect(known).toContain(b.type));
  });
  expect(templateById("nope").id).toBe("cinematic");
});

test("cleanBlocks drops empty placeholders but keeps real content", () => {
  const blocks = [
    ...templateById("journal").starter,
    { type: "gallery", title: "Set", images: [{ src: "/api/showcase/media/1?v=a", caption: "" }, { src: "", caption: "x" }] },
    { type: "credits", items: [{ role: "Director", name: "A" }, { role: " ", name: "" }] },
    { type: "paragraph", text: "Real words" },
  ];
  const out = cleanBlocks(blocks);
  expect(out.find((b) => b.type === "gallery").images).toHaveLength(1);
  expect(out.filter((b) => b.type === "credits").map((b) => b.items)).toEqual([
    [{ role: "Director", name: "" }, { role: "Editor", name: "" }, { role: "Colourist", name: "" }],
    [{ role: "Director", name: "A" }],
  ]);
  expect(out.some((b) => b.type === "paragraph" && b.text === "")).toBe(false);
  expect(out.some((b) => b.type === "video")).toBe(false); // starter video has no src
  BLOCK_TYPES.forEach(({ type }) => expect(emptyBlock(type).type).toBe(type));
});

test("slugify makes page addresses the API accepts", () => {
  expect(slugify("  Event Horizon — Live!  ")).toBe("event-horizon-live");
  expect(slugify("Juno & The Wire")).toBe("juno-the-wire");
  expect(slugify("a".repeat(100))).toHaveLength(80);
});
