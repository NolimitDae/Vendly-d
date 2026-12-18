"use client";

import { useState } from "react";
import { toast } from "react-toastify";
import { Check, ChevronDown, KeyRound, Loader2, Mail } from "lucide-react";
import { AccountService } from "@/service/account/account.service";
import { looksLikeEmail, passwordProblems, passwordReady } from "@/lib/passwordRules";
import { cn } from "@/lib/utils";

const inputCls =
  "w-full rounded-xl border border-gray-200 bg-white px-4 py-2.5 text-sm text-gray-900 focus:outline-none focus:ring-2 focus:ring-primary dark:border-gray-700 dark:bg-gray-700 dark:text-white";
const btnCls =
  "flex items-center justify-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground transition hover:bg-primary/90 disabled:opacity-60";

const message = (res: any, fallback: string) => res?.data?.message || fallback;

function Section({ icon, title, sub, open, onToggle, children }: { icon: React.ReactNode; title: string; sub: string; open: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <div className="border-b border-gray-100 last:border-0 dark:border-gray-700">
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-center gap-3 p-6 text-left">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10">{icon}</div>
        <div className="flex-1">
          <h2 className="font-semibold text-gray-900 dark:text-white">{title}</h2>
          <p className="text-sm text-gray-500 dark:text-gray-400">{sub}</p>
        </div>
        <ChevronDown className={cn("h-5 w-5 text-gray-400 transition", open && "rotate-180")} />
      </button>
      {open && <div className="space-y-3 px-6 pb-6">{children}</div>}
    </div>
  );
}

function Rule({ ok, label }: { ok: boolean; label: string }) {
  return (
    <li className={cn("flex items-center gap-1.5 text-xs", ok ? "text-green-600 dark:text-green-400" : "text-gray-400")}>
      <Check className="h-3.5 w-3.5" /> {label}
    </li>
  );
}

function ChangePassword() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const rules = passwordProblems(current, next, confirm);

  const save = async () => {
    setBusy(true);
    try {
      const res = await AccountService.changePassword(current, next);
      if (res.data?.success) {
        toast.success("Password changed. You've been signed out on your other devices.");
        setCurrent("");
        setNext("");
        setConfirm("");
      } else {
        toast.error(message(res, "Check your current password and try again."));
      }
    } catch {
      toast.error("Couldn't change your password. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <input type="password" autoComplete="current-password" placeholder="Current password" value={current} onChange={(e) => setCurrent(e.target.value)} maxLength={128} className={inputCls} />
      <input type="password" autoComplete="new-password" placeholder="New password" value={next} onChange={(e) => setNext(e.target.value)} maxLength={128} className={inputCls} />
      <input type="password" autoComplete="new-password" placeholder="Type the new password again" value={confirm} onChange={(e) => setConfirm(e.target.value)} maxLength={128} className={inputCls} />
      <ul className="grid grid-cols-2 gap-1">
        <Rule ok={rules.longEnough} label="8 or more characters" />
        <Rule ok={rules.hasSymbol} label="A symbol (like ! or #)" />
        <Rule ok={rules.different} label="Not your current one" />
        <Rule ok={rules.matches} label="Both match" />
      </ul>
      <p className="text-xs text-gray-500 dark:text-gray-400">
        Signed up with Google or Apple and never set a password? Use &ldquo;Forgot password&rdquo; on the sign-in page to set one.
      </p>
      <button type="button" onClick={save} disabled={busy || !passwordReady(current, next, confirm)} className={btnCls}>
        {busy && <Loader2 className="h-4 w-4 animate-spin" />} Change password
      </button>
    </>
  );
}

function ChangeEmail() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  const sendCode = async () => {
    setBusy(true);
    try {
      const res = await AccountService.requestEmailChange(email.trim(), password);
      if (res.data?.success) {
        setSent(true);
        toast.success(`We sent a code to ${email.trim()}`);
      } else {
        toast.error(message(res, "Couldn't send the code. Try again."));
      }
    } catch {
      toast.error("Couldn't send the code. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const confirmChange = async () => {
    setBusy(true);
    try {
      const res = await AccountService.changeEmail(email.trim(), code, password);
      if (res.data?.success) {
        toast.success("Email changed. Use it next time you sign in. You've been signed out on your other devices.");
        setEmail("");
        setPassword("");
        setCode("");
        setSent(false);
      } else {
        toast.error(message(res, "That code didn't work. Try again."));
      }
    } catch {
      toast.error("Couldn't change your email. Try again.");
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <>
        <p className="text-sm text-gray-600 dark:text-gray-300">
          Enter the 6-digit code we sent to <strong>{email.trim()}</strong>. It&apos;s good for a few minutes.
        </p>
        <input
          inputMode="numeric"
          autoComplete="one-time-code"
          aria-label="Code from the email"
          placeholder="000000"
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          className={cn(inputCls, "text-center font-mono text-lg tracking-[0.4em]")}
          autoFocus
        />
        <div className="flex gap-2">
          <button type="button" onClick={() => { setSent(false); setCode(""); }} disabled={busy} className="flex-1 rounded-xl border border-gray-200 py-2.5 text-sm text-gray-700 dark:border-gray-700 dark:text-gray-300">
            Back
          </button>
          <button type="button" onClick={confirmChange} disabled={busy || code.length !== 6} className={cn(btnCls, "flex-1")}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />} Change email
          </button>
        </div>
        <button type="button" onClick={sendCode} disabled={busy} className="text-xs font-medium text-primary hover:underline">
          Send a new code
        </button>
      </>
    );
  }

  return (
    <>
      <input type="email" autoComplete="email" placeholder="New email address" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={255} className={inputCls} />
      <input type="password" autoComplete="current-password" placeholder="Current password" value={password} onChange={(e) => setPassword(e.target.value)} maxLength={128} className={inputCls} />
      <p className="text-xs text-gray-500 dark:text-gray-400">We&apos;ll send a code to the new address to make sure it&apos;s yours.</p>
      <button type="button" onClick={sendCode} disabled={busy || !looksLikeEmail(email) || !password} className={btnCls}>
        {busy && <Loader2 className="h-4 w-4 animate-spin" />} Send code
      </button>
    </>
  );
}

/** Password and sign-in email, changed while signed in. */
export default function SignInDetailsCard() {
  const [open, setOpen] = useState<"password" | "email" | null>(null);
  const toggle = (k: "password" | "email") => setOpen(open === k ? null : k);
  return (
    <div className="mb-6 overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-sm dark:border-gray-700 dark:bg-gray-800">
      <Section icon={<KeyRound className="h-5 w-5 text-primary" />} title="Change password" sub="Needs your current password" open={open === "password"} onToggle={() => toggle("password")}>
        <ChangePassword />
      </Section>
      <Section icon={<Mail className="h-5 w-5 text-primary" />} title="Change email" sub="The email you sign in with" open={open === "email"} onToggle={() => toggle("email")}>
        <ChangeEmail />
      </Section>
    </div>
  );
}
