import showcaseService from "../../../services/showcaseService";
import { collectImages, loadGalleryImages, MAX_GALLERY_IMAGES } from "../galleryImages";

jest.mock("../../../services/showcaseService", () => {
  const svc = { list: jest.fn(), get: jest.fn() };
  return {
    __esModule: true,
    default: svc,
    showcaseService: svc,
    mediaUrl: (u) => (u && u.startsWith("/api/") ? `https://api.example${u}` : u || ""),
  };
});

const film = (title, blocks) => ({ slug: title.toLowerCase(), title, artist: "Artist", blocks });

describe("collectImages", () => {
  it("takes BTS gallery images first, then image blocks, without repeats or empty sources", () => {
    const out = collectImages([
      film("One", [
        { type: "image", src: "/api/showcase/media/9", caption: "Hero" },
        { type: "gallery", images: [{ src: "/api/showcase/media/1", caption: "Rig" }, { src: "", caption: "x" }, { src: "/api/showcase/media/1" }] },
      ]),
      film("Two", [{ type: "gallery", images: [{ src: "https://cdn.example/a.jpg" }] }, { type: "paragraph", text: "hi" }]),
    ]);
    expect(out.map((i) => i.url)).toEqual([
      "https://api.example/api/showcase/media/1",
      "https://cdn.example/a.jpg",
      "https://api.example/api/showcase/media/9",
    ]);
    expect(out[0]).toMatchObject({ caption: "Rig", title: "Rig", film: "One", artist: "Artist" });
    expect(out[1]).toMatchObject({ caption: "Behind the scenes · Two · Artist", title: "Two", film: "Two" });
  });

  it("caps the list and tolerates films without blocks", () => {
    const images = Array.from({ length: 40 }, (_, i) => ({ src: `/img/${i}.jpg` }));
    expect(collectImages([film("Big", [{ type: "gallery", images }]), { title: "Empty" }])).toHaveLength(MAX_GALLERY_IMAGES);
  });
});

describe("loadGalleryImages", () => {
  beforeEach(() => jest.spyOn(console, "warn").mockImplementation(() => {}));
  afterEach(() => jest.restoreAllMocks());

  it("reads each published film and skips the ones that fail", async () => {
    showcaseService.list.mockResolvedValue([{ slug: "one" }, { slug: "two" }]);
    showcaseService.get.mockImplementation(async (slug) => {
      if (slug === "two") throw new Error("Film not found");
      return film("One", [{ type: "gallery", images: [{ src: "/b.jpg" }] }]);
    });
    await expect(loadGalleryImages()).resolves.toEqual([
      { url: "/b.jpg", caption: "Behind the scenes · One · Artist", title: "One", film: "One", artist: "Artist" },
    ]);
  });

  it("returns an empty list when the showcase can't be reached", async () => {
    showcaseService.list.mockRejectedValue(new Error("Network Error"));
    await expect(loadGalleryImages()).resolves.toEqual([]);
  });
});
