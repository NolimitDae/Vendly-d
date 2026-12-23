import { RefreshCw } from "lucide-react";

/** Shown when something couldn't be loaded, so it isn't mistaken for "nothing here". */
export default function LoadFailed({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center gap-3 rounded-2xl bg-white dark:bg-gray-800 p-6 text-center shadow-sm">
      <p className="text-sm text-gray-600 dark:text-gray-300">We couldn&apos;t load {what}. Check your connection and try again.</p>
      <button type="button" onClick={onRetry} className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary/90">
        <RefreshCw className="w-4 h-4" aria-hidden />
        Try again
      </button>
    </div>
  );
}
