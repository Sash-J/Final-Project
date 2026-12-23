import { quadMatrix } from "../wallPanel";
import { mailtoHref, telHref, validateContact, waHref, FORM_LIMITS } from "../contactInfo";

// apply a matrix3d() string to a point (x, y, 0, 1) and return the projected screen point
function apply(str, x, y) {
  const m = str.slice(9, -1).split(",").map(Number); // column-major
  const X = m[0] * x + m[4] * y + m[12];
  const Y = m[1] * x + m[5] * y + m[13];
  const W = m[3] * x + m[7] * y + m[15];
  return [X / W, Y / W];
}
const close = ([a, b], [c, d]) => {
  expect(a).toBeCloseTo(c, 4);
  expect(b).toBeCloseTo(d, 4);
};

describe("quadMatrix", () => {
  it("maps the element's corners onto an affine quad", () => {
    const q = [[100, 50], [500, 50], [500, 350], [100, 350]];
    const m = quadMatrix(800, 600, q);
    close(apply(m, 0, 0), q[0]);
    close(apply(m, 800, 0), q[1]);
    close(apply(m, 800, 600), q[2]);
    close(apply(m, 0, 600), q[3]);
    close(apply(m, 400, 300), [300, 200]);
  });

  it("maps the corners onto a perspective quad", () => {
    const q = [[120, 80], [900, 40], [940, 620], [100, 560]];
    const m = quadMatrix(1040, 560, q);
    close(apply(m, 0, 0), q[0]);
    close(apply(m, 1040, 0), q[1]);
    close(apply(m, 1040, 560), q[2]);
    close(apply(m, 0, 560), q[3]);
  });

  it("rejects degenerate, mirrored or invalid quads", () => {
    expect(quadMatrix(100, 100, [[0, 0], [0, 0], [0, 0], [0, 0]])).toBeNull();
    expect(quadMatrix(100, 100, [[100, 0], [0, 0], [0, 100], [100, 100]])).toBeNull(); // mirrored
    expect(quadMatrix(100, 100, [[0, 0], [100, 100], [100, 0], [0, 100]])).toBeNull(); // bow-tie
    expect(quadMatrix(100, 100, [[0, 0], [100, 0], [NaN, 100], [0, 100]])).toBeNull();
    expect(quadMatrix(0, 100, [[0, 0], [100, 0], [100, 100], [0, 100]])).toBeNull();
    expect(quadMatrix(100, 100, null)).toBeNull();
  });
});

describe("contact links", () => {
  it("builds tel: and WhatsApp links from display numbers", () => {
    expect(telHref("+94 11 000 0001")).toBe("tel:+94110000001");
    expect(telHref("011-000-0001")).toBe("tel:0110000001");
    expect(telHref("")).toBe("");
    expect(waHref("+94 77 000 0001")).toBe("https://wa.me/94770000001");
    expect(waHref(undefined)).toBe("");
  });

  it("builds an encoded mailto: link from the form", () => {
    const href = mailtoHref({ name: " Ana ", email: "ana@example.com", message: "Hi & hello?\nBye" }, "to@example.com");
    expect(href.startsWith("mailto:to@example.com?subject=")).toBe(true);
    const q = new URLSearchParams(href.split("?")[1]);
    expect(q.get("subject")).toBe("New enquiry from Ana");
    expect(q.get("body")).toBe("Hi & hello?\nBye\n\n— Ana\nReply to: ana@example.com");
  });
});

describe("validateContact", () => {
  it("accepts a complete form", () => {
    expect(validateContact({ name: "Ana", email: "ana@example.com", message: "A video" })).toEqual({});
  });

  it("flags missing, malformed and over-long fields", () => {
    expect(Object.keys(validateContact({}))).toEqual(["name", "email", "message"]);
    expect(validateContact({ name: "Ana", email: "nope", message: "x" }).email).toBeTruthy();
    expect(validateContact({ name: "   ", email: "a@b.co", message: "x" }).name).toBeTruthy();
    const long = "x".repeat(FORM_LIMITS.message + 1);
    expect(validateContact({ name: "Ana", email: "a@b.co", message: long }).message).toBeTruthy();
  });
});
