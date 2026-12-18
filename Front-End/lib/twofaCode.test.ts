import { cleanCode, codeReady } from "./twofaCode";

describe("two-step sign-in codes", () => {
  it("keeps an app code to 6 digits", () => {
    expect(cleanCode("12a 34-567", false)).toBe("123456");
  });

  it("keeps a backup code however it is pasted", () => {
    expect(cleanCode(" K7M2Q X9P4T ")).toBe("k7m2qx9p4t");
    expect(cleanCode("k7m2q-x9p4t-extra")).toBe("k7m2q-x9p4t");
  });

  it("knows when the code is complete", () => {
    expect(codeReady("123456")).toBe(true);
    expect(codeReady("k7m2q-x9p4t")).toBe(true);
    expect(codeReady("k7m2qx9p4t")).toBe(true);
    expect(codeReady("12345")).toBe(false);
    expect(codeReady("k7m2q-x9p4")).toBe(false);
  });
});
