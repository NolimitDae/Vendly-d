import { CookieHelper } from "../../helper/cookie.helper";
import { Fetch } from "../../lib/Fetch";

const authHeaders = () => ({
  headers: {
    "Content-Type": "application/json",
    Authorization: `Bearer ${CookieHelper.get({ key: "token" })}`,
  },
});

/** Password and sign-in email, changed while signed in. Other devices are signed out after either. */
export const AccountService = {
  changePassword: async (old_password: string, new_password: string) =>
    Fetch.post("/auth/change-password", { old_password, new_password }, authHeaders()),

  // sends a 6-digit code to the new address (needs the current password)
  requestEmailChange: async (email: string, current_password: string) =>
    Fetch.post("/auth/request-email-change", { email, current_password }, authHeaders()),

  changeEmail: async (email: string, token: string, current_password: string) =>
    Fetch.post("/auth/change-email", { email, token, current_password }, authHeaders()),
};
