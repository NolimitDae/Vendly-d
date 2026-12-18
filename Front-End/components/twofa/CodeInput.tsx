"use client";

import { useState } from "react";
import { cleanCode } from "@/lib/twofaCode";
import { cn } from "@/lib/utils";

/**
 * The code box for two-step login. Shows the number pad for the authenticator app's 6 digits, with a
 * switch to type a backup code instead (letters and digits) when the phone isn't to hand.
 */
export default function CodeInput({
  value,
  onChange,
  className,
  allowBackup = true,
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  className?: string;
  allowBackup?: boolean;
  autoFocus?: boolean;
}) {
  const [backup, setBackup] = useState(false);
  return (
    <div>
      <input
        type="text"
        aria-label={backup ? "Backup code" : "Authenticator code"}
        inputMode={backup ? "text" : "numeric"}
        autoComplete="one-time-code"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        maxLength={backup ? 11 : 6}
        value={value}
        onChange={(e) => onChange(cleanCode(e.target.value, backup))}
        placeholder={backup ? "xxxxx-xxxxx" : "000000"}
        className={cn(className, backup && "tracking-[0.15em]")}
        autoFocus={autoFocus}
      />
      {allowBackup && (
        <button
          type="button"
          onClick={() => {
            setBackup(!backup);
            onChange("");
          }}
          className="mt-2 text-xs font-medium text-primary hover:underline"
        >
          {backup ? "Use the code from my authenticator app" : "Lost your phone? Use a backup code"}
        </button>
      )}
    </div>
  );
}
