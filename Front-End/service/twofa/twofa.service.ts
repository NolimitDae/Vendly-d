import { CookieHelper } from "../../helper/cookie.helper";
import { Fetch } from "../../lib/Fetch";

const authHeaders = () => ({
  headers: {
    "Content-Type": "application/json",
    Authorization: `Bearer ${CookieHelper.get({ key: "token" })}`,
  },
});

export const TwoFAService = {
  getStatus: async () => Fetch.get("/auth/2fa-status", authHeaders()),

  generateSecret: async () =>
    Fetch.post("/auth/generate-2fa-secret", {}, authHeaders()),

  verifyToken: async (token: string) =>
    Fetch.post("/auth/verify-2fa", { token }, authHeaders()),

  // the server only turns 2FA on with a current code from the authenticator app
  enable: async (token: string) =>
    Fetch.post("/auth/enable-2fa", { token }, authHeaders()),

  // a new set of backup codes (the old ones stop working); needs the app's current code
  regenerateBackupCodes: async (token: string) =>
    Fetch.post("/auth/2fa-backup-codes", { token }, authHeaders()),

  // the app's code or a backup code
  disable: async (token: string) =>
    Fetch.post("/auth/disable-2fa", { token }, authHeaders()),
};
