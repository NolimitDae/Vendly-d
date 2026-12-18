"use client";

import { useState } from "react";
import { Copy, Download, KeyRound, Loader2 } from "lucide-react";
import { toast } from "react-toastify";
import { TwoFAService } from "@/service/twofa/twofa.service";
import CodeInput from "./CodeInput";

/** The backup codes, shown once: copy or download them, then they're gone from the screen. */
export function BackupCodesList({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const text = codes.join("\n");
  const copy = () =>
    navigator.clipboard?.writeText(text).then(
      () => toast.success("Backup codes copied"),
      () => toast.error("Couldn't copy, write them down instead"),
    );
  const download = () => {
    const blob = new Blob([`Vendly backup codes (each works once)\n\n${text}\n`], { type: "text/plain" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "vendly-backup-codes.txt";
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50 p-4 dark:border-amber-800/50 dark:bg-amber-900/20">
      <p className="text-sm font-semibold text-gray-900 dark:text-white">Save your backup codes</p>
      <p className="text-xs text-gray-600 dark:text-gray-300">
        If you lose your phone, sign in with one of these instead of the app&apos;s code. Each works once.
        This is the only time they&apos;re shown, so keep them somewhere safe.
      </p>
      <ul className="grid grid-cols-2 gap-2 font-mono text-sm text-gray-900 dark:text-white">
        {codes.map((c) => (
          <li key={c} className="rounded-lg bg-white px-3 py-1.5 text-center dark:bg-gray-800">
            {c}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={copy} className="flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-medium text-gray-700 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200">
          <Copy className="h-3.5 w-3.5" /> Copy
        </button>
        <button type="button" onClick={download} className="flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs font-medium text-gray-700 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200">
          <Download className="h-3.5 w-3.5" /> Download
        </button>
        <button type="button" onClick={onDone} className="ml-auto rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground">
          I&apos;ve saved them
        </button>
      </div>
    </div>
  );
}

/** How many backup codes are left, and making a new set (needs the app's current code). */
export function BackupCodesManager({ left, onLeftChange }: { left: number | null; onLeftChange: (n: number) => void }) {
  const [asking, setAsking] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);

  const make = async () => {
    setBusy(true);
    try {
      const res = await TwoFAService.regenerateBackupCodes(code);
      if (res.data?.success) {
        setCodes(res.data.data.backup_codes);
        onLeftChange(res.data.data.backup_codes.length);
        setAsking(false);
        setCode("");
      } else {
        toast.error(res.data?.message || "Invalid code, try again");
      }
    } catch {
      toast.error("Couldn't make new backup codes");
    } finally {
      setBusy(false);
    }
  };

  if (codes) return <BackupCodesList codes={codes} onDone={() => setCodes(null)} />;

  return (
    <div className="space-y-3">
      <p className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-300">
        <KeyRound className="h-4 w-4" />
        {left === null ? "Backup codes" : left === 0 ? "No backup codes left. Make new ones." : `${left} backup code${left === 1 ? "" : "s"} left`}
      </p>
      {!asking ? (
        <button type="button" onClick={() => setAsking(true)} className="text-sm font-medium text-primary hover:underline">
          Make new backup codes
        </button>
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-gray-500 dark:text-gray-400">Enter the code from your authenticator app. Your old backup codes will stop working.</p>
          <CodeInput
            value={code}
            onChange={setCode}
            allowBackup={false}
            autoFocus
            className="w-full rounded-xl border border-gray-200 bg-white px-4 py-2.5 text-center font-mono tracking-[0.4em] text-gray-900 dark:border-gray-700 dark:bg-gray-700 dark:text-white"
          />
          <div className="flex gap-2">
            <button type="button" onClick={() => { setAsking(false); setCode(""); }} disabled={busy} className="flex-1 rounded-xl border border-gray-200 py-2 text-sm text-gray-700 dark:border-gray-700 dark:text-gray-300">
              Cancel
            </button>
            <button type="button" onClick={make} disabled={busy || code.length !== 6} className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-primary py-2 text-sm font-semibold text-primary-foreground disabled:opacity-60">
              {busy && <Loader2 className="h-4 w-4 animate-spin" />} Make new codes
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
