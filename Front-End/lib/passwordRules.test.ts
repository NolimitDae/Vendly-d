import { looksLikeEmail, passwordProblems, passwordReady } from "./passwordRules";

describe("changing a password", () => {
  it("needs 8+ characters, a symbol, a new password and a match", () => {
    expect(passwordReady("old-pass!", "new-pass!", "new-pass!")).toBe(true);
    expect(passwordReady("", "new-pass!", "new-pass!")).toBe(false);
    expect(passwordProblems("x", "short!", "short!").longEnough).toBe(false);
    expect(passwordProblems("x", "nosymbol1", "nosymbol1").hasSymbol).toBe(false);
    expect(passwordProblems("same-pass!", "same-pass!", "same-pass!").different).toBe(false);
    expect(passwordProblems("x", "new-pass!", "new-pass?").matches).toBe(false);
  });

  it("checks the new email's shape", () => {
    expect(looksLikeEmail(" me@vendly.com ")).toBe(true);
    expect(looksLikeEmail("me@vendly")).toBe(false);
  });
});
