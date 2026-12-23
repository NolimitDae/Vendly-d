import { CookieHelper } from "@/helper/cookie.helper";

/**
 * Request headers for an API call. The login itself travels in an HttpOnly cookie; the token here is
 * only for sessions from before that (lib/Fetch.ts drops the header when there is none).
 */
export const authHeaders = (multipart = false) => ({
  headers: {
    "Content-Type": multipart ? "multipart/form-data" : "application/json",
    Authorization: `Bearer ${CookieHelper.get({ key: "token" })}`,
  },
});
