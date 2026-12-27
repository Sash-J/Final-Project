import { youTubeId, youTubeThumb } from "../youtube";
import { SAMPLE_FILMS } from "../templates";

describe("youTubeId", () => {
  it.each([
    ["https://youtu.be/hr_iTH7uNzs", "hr_iTH7uNzs"],
    ["https://youtu.be/RrIWqsicsyY?si=abc", "RrIWqsicsyY"],
    ["https://www.youtube.com/watch?v=WYar9LPKMPE&t=30s", "WYar9LPKMPE"],
    ["https://m.youtube.com/watch?v=WYar9LPKMPE", "WYar9LPKMPE"],
    ["https://www.youtube.com/embed/WYar9LPKMPE", "WYar9LPKMPE"],
    ["https://youtube.com/shorts/WYar9LPKMPE", "WYar9LPKMPE"],
    ["https://www.youtube-nocookie.com/embed/WYar9LPKMPE?rel=0", "WYar9LPKMPE"],
  ])("reads %s", (url, id) => expect(youTubeId(url)).toBe(id));

  it.each([
    "",
    null,
    "/building/videos/led-left.mp4",
    "https://cdn.example.com/film.mp4",
    "https://youtube.com.evil.example/watch?v=WYar9LPKMPE",
    "https://www.youtube.com/watch?v=short",
    "https://vimeo.com/12345",
  ])("ignores %s", (url) => expect(youTubeId(url)).toBeNull());
});

it("builds thumbnail URLs", () => {
  expect(youTubeThumb("hr_iTH7uNzs")).toBe("https://i.ytimg.com/vi/hr_iTH7uNzs/maxresdefault.jpg");
});

it("default line-up is the three YouTube films", () => {
  expect(SAMPLE_FILMS.map((f) => youTubeId(f.video_url))).toEqual([
    "ijsbuhRAtZE", "4RjK_woE4MM", "RbyVEuYSVLU", "ok0DFMphhCU", "BX8CZUaI378", "xFYIvG7S2XA",
    "vEffTJGY4_s", "W-ZYJkNO_Bs", "_PnpuZ23Tvs", "zoBqs_vLEK4", "ZslXVhpr_FI",
  ]);
});
