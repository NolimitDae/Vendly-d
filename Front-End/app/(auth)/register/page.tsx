"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Logo from "@/components/brand/Logo";
import Link from "next/link";
import { AuthService } from "@/service/auth/auth.service";
import { CookieHelper } from "@/helper/cookie.helper";
import { toast } from "react-toastify";
import { Loader2, Eye, EyeOff } from "lucide-react";
import SocialSignIn, { socialSignInOffered } from "@/components/Dashboard/auth/login/SocialSignIn";
import { returnTo, withReturn } from "@/lib/returnTo";

type AccountType = "CLIENT" | "VENDOR" | "EVENT_PLANNER";

const TYPE_OPTIONS: { value: AccountType; label: string; desc: string }[] = [
  { value: "CLIENT", label: "Customer", desc: "Book services from vendors" },
  { value: "VENDOR", label: "Vendor", desc: "List and sell your services" },
  { value: "EVENT_PLANNER", label: "Event Planner", desc: "Offer full event planning" },
];

export default function RegisterPage() {
  const router = useRouter();
  const [step, setStep] = useState<"type" | "details">("type");
  const [accountType, setAccountType] = useState<AccountType>("CLIENT");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  // the page to go back to once signed up (someone who tapped "Book now" on a listing)
  const [back, setBack] = useState<string | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [termsError, setTermsError] = useState(false);
  const [form, setForm] = useState({
    first_name: "",
    last_name: "",
    email: "",
    password: "",
    business_name: "",
    phone: "",
  });
  const [errors, setErrors] = useState<Partial<typeof form>>({});

  // Landing page links send ?type=VENDOR so vendors start with their account type selected.
  useEffect(() => {
    const type = new URLSearchParams(window.location.search).get("type");
    if (TYPE_OPTIONS.some((o) => o.value === type)) setAccountType(type as AccountType);
    // here to book: no need to ask what kind of account
    const to = returnTo();
    setBack(to);
    if (to && type === "CLIENT") setStep("details");
  }, []);

  const set = (field: keyof typeof form, value: string) =>
    setForm((prev) => ({ ...prev, [field]: value }));

  const validate = () => {
    const errs: Partial<typeof form> = {};
    if (!form.first_name.trim()) errs.first_name = "Required";
    if (!form.last_name.trim()) errs.last_name = "Required";
    if (!form.email.trim() || !/^\S+@\S+\.\S+$/.test(form.email))
      errs.email = "Valid email required";
    if (form.password.length < 8)
      errs.password = "Minimum 8 characters";
    if (accountType !== "CLIENT" && !form.business_name.trim())
      errs.business_name = "Business name required";
    setErrors(errs);
    return Object.keys(errs).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validate()) return;
    if (!accepted) {
      setTermsError(true);
      return;
    }

    setLoading(true);
    try {
      const payload: Record<string, string | boolean> = {
        first_name: form.first_name.trim(),
        last_name: form.last_name.trim(),
        email: form.email.trim(),
        password: form.password,
        type: accountType,
        accepted_terms: true,
      };
      if (form.business_name.trim()) payload.business_name = form.business_name.trim();
      if (form.phone.trim()) payload.phone = form.phone.trim();

      const res = await AuthService.register(payload as any);
      if (res.data?.success) {
        toast.success("Account created! Check your email to verify.");
        // only a customer goes back to the listing; a new vendor or planner starts at their own home
        router.push(withReturn(`/otp?email=${encodeURIComponent(String(payload.email))}&purpose=verify`, accountType === "CLIENT" ? back : null));
      } else {
        toast.error(res.data?.message || "Registration failed");
      }
    } catch (err: any) {
      toast.error(err?.response?.data?.message || "Registration failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex flex-col lg:flex-row min-h-screen p-5">
      {/* Left */}
      <div className="flex justify-center items-start lg:items-center w-full lg:w-1/2 px-4 py-8">
        <div className="w-full max-w-[28rem] space-y-6">
          {/* Same rhythm as the login page: logo, then a clear gap, then the heading */}
          <div>
            <Logo variant="mark" size={34} />
            <h2 className="mt-6 mb-2 text-2xl sm:text-[2rem] font-semibold text-gray-900 dark:text-white leading-[130%]">
              Create your account
            </h2>
            <p className="text-gray-500 text-sm dark:text-gray-400">
              Already have an account?{" "}
              <Link href={withReturn("/login", back)} className="text-plum-700 dark:text-orchid-300 font-medium hover:underline">
                Log in
              </Link>
            </p>
            {back && accountType === "CLIENT" && (
              <p className="mt-3 text-sm text-gray-700 dark:text-gray-300">You&apos;ll go straight back to where you left off.</p>
            )}
          </div>

          {back && socialSignInOffered() && (
            <div className="space-y-4">
              <SocialSignIn />
              <p className="text-center text-sm text-gray-500 dark:text-gray-400">or use your email</p>
            </div>
          )}

          {step === "type" ? (
            <div className="space-y-4">
              <p className="font-medium text-gray-700 dark:text-gray-300">I want to join as:</p>
              {TYPE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setAccountType(opt.value)}
                  className={`w-full text-left p-4 rounded-2xl border-2 transition ${
                    accountType === opt.value
                      ? "border-orchid-500 bg-blush-50 dark:bg-plum-900/40"
                      : "border-gray-200 dark:border-gray-700 hover:border-gray-300"
                  }`}
                >
                  <p className={`font-semibold ${accountType === opt.value ? "text-plum-900 dark:text-white" : "text-gray-900 dark:text-white"}`}>
                    {opt.label}
                  </p>
                  <p className="text-sm text-gray-500 mt-0.5 dark:text-gray-400">{opt.desc}</p>
                </button>
              ))}
              {accountType !== "CLIENT" && (
                <div className="rounded-2xl bg-emerald-50 dark:bg-emerald-900/20 p-4 text-sm text-gray-700 dark:text-gray-200">
                  <p className="font-semibold text-gray-900 dark:text-white">No lead fees, ever</p>
                  <p className="mt-1">
                    Customer messages and quote requests are free to see and answer. Vendly&apos;s commission comes only out of bookings you
                    actually get, and Vendly holds the customer&apos;s payment so you get paid for the work you do.
                  </p>
                </div>
              )}
              <button
                type="button"
                onClick={() => setStep("details")}
                className="w-full py-3 rounded-2xl bg-brand text-white font-semibold hover:opacity-90 transition"
              >
                Continue
              </button>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <button
                type="button"
                onClick={() => setStep("type")}
                className="text-sm text-gray-400 hover:text-gray-600 mb-1"
              >
                ← Change account type
              </button>

              <div className="inline-flex items-center gap-2 px-3 py-1.5 bg-blush-100 text-plum-700 rounded-full text-sm font-medium">
                {TYPE_OPTIONS.find((o) => o.value === accountType)?.label}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    First Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    value={form.first_name}
                    onChange={(e) => set("first_name", e.target.value)}
                    placeholder="John"
                    className="w-full px-4 py-2.5 rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-primary text-gray-900 dark:text-white text-sm"
                  />
                  {errors.first_name && <p className="text-red-500 text-xs mt-1">{errors.first_name}</p>}
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    Last Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    value={form.last_name}
                    onChange={(e) => set("last_name", e.target.value)}
                    placeholder="Doe"
                    className="w-full px-4 py-2.5 rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-primary text-gray-900 dark:text-white text-sm"
                  />
                  {errors.last_name && <p className="text-red-500 text-xs mt-1">{errors.last_name}</p>}
                </div>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  Email <span className="text-red-500">*</span>
                </label>
                <input
                  type="email"
                  value={form.email}
                  onChange={(e) => set("email", e.target.value)}
                  placeholder="john@example.com"
                  className="w-full px-4 py-2.5 rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-primary text-gray-900 dark:text-white text-sm"
                />
                {errors.email && <p className="text-red-500 text-xs mt-1">{errors.email}</p>}
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  Password <span className="text-red-500">*</span>
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? "text" : "password"}
                    value={form.password}
                    onChange={(e) => set("password", e.target.value)}
                    placeholder="Min. 8 characters"
                    className="w-full px-4 py-2.5 pr-11 rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-primary text-gray-900 dark:text-white text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((p) => !p)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                {errors.password && <p className="text-red-500 text-xs mt-1">{errors.password}</p>}
              </div>

              {accountType !== "CLIENT" && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    Business Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    value={form.business_name}
                    onChange={(e) => set("business_name", e.target.value)}
                    placeholder="e.g. Smith Photography LLC"
                    className="w-full px-4 py-2.5 rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-primary text-gray-900 dark:text-white text-sm"
                  />
                  {errors.business_name && <p className="text-red-500 text-xs mt-1">{errors.business_name}</p>}
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  Phone (optional)
                </label>
                <input
                  type="tel"
                  value={form.phone}
                  onChange={(e) => set("phone", e.target.value)}
                  placeholder="+1 555 000 0000"
                  className="w-full px-4 py-2.5 rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-primary text-gray-900 dark:text-white text-sm"
                />
              </div>

              <div>
                <label className="flex items-start gap-2.5 text-sm text-gray-600 dark:text-gray-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={accepted}
                    onChange={(e) => {
                      setAccepted(e.target.checked);
                      if (e.target.checked) setTermsError(false);
                    }}
                    aria-describedby={termsError ? "terms-error" : undefined}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-gray-300 accent-plum-700"
                  />
                  <span>
                    I have read and agree to the{" "}
                    <Link href="/terms" target="_blank" className="text-plum-700 dark:text-orchid-300 font-medium hover:underline">Terms of Service</Link>
                    {" "}and acknowledge the{" "}
                    <Link href="/privacy" target="_blank" className="text-plum-700 dark:text-orchid-300 font-medium hover:underline">Privacy Policy</Link>.
                  </span>
                </label>
                {termsError && (
                  <p id="terms-error" role="alert" className="text-red-500 text-xs mt-1">
                    Please accept the Terms of Service and Privacy Policy to continue.
                  </p>
                )}
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-3 rounded-2xl bg-brand text-white font-semibold hover:opacity-90 transition disabled:opacity-60 flex items-center justify-center gap-2"
              >
                {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                Create Account
              </button>

            </form>
          )}
        </div>
      </div>

      {/* Right — gradient panel */}
      <div className="hidden lg:flex lg:w-1/2 bg-linear-to-br from-plum-950 via-plum-900 to-plum-500 items-center justify-center pl-20 pt-20 rounded-2xl">
        <div>
          <div className="mb-10">
            <Logo variant="horizontal" tone="dark" size={50} />
          </div>
          <div className="space-y-2 mb-8">
            <h2 className="text-[2rem] leading-[130%] text-white">Join Vendly today</h2>
            <p className="text-white/70 text-sm leading-[160%] max-w-xs">
              Connect with customers, showcase your services, and grow your business on one powerful platform.
            </p>
          </div>
          <div className="flex gap-2 mb-10">
            <div className="w-6 h-1 bg-white rounded-lg" />
            <div className="w-3 h-1 bg-white/30 rounded-lg" />
            <div className="w-3 h-1 bg-white/30 rounded-lg" />
          </div>
          <div className="space-y-3 max-w-xs">
            {["List your services for free", "Get discovered by thousands", "Manage bookings in one place"].map((item) => (
              <div key={item} className="flex items-center gap-3 text-white/90 text-sm">
                <div className="w-2 h-2 bg-white rounded-full flex-shrink-0" />
                {item}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
