"use client";

import Link from "next/link";
import { isLoggedIn as hasSession, signOut } from "@/lib/session";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { HiOutlineMenu, HiX } from "react-icons/hi";
import Image from "next/image";
import Logo from "@/components/brand/Logo";
import { nav, VENDOR_SIGNUP_HREF } from "@/components/landing/content";
import { ClipboardList, FileSignature, Package, LogOut, LayoutDashboard, ShoppingBag, Calendar, BookOpen, Store, Heart, Bell, Check, MessageSquare, Wallet, TrendingUp, CreditCard, Settings, Repeat, PlusSquare, Receipt, Star, Tag, Megaphone, type LucideIcon } from "lucide-react";

import { cn } from "@/lib/utils";
import GlideNav from "@/components/shared/GlideNav";
import Container from "@/app/_components/Container";
import { ThemeToggle } from "@/components/theme/ThemeToggle";
import { useFeature, useFeatureOptIn } from "@/hooks/useFeature";
import { AuthService } from "@/service/auth/auth.service";
import { useNotifications } from "@/hooks/useNotifications";
import dayjs from "dayjs";
import relativeTime from "dayjs/plugin/relativeTime";
import { SIGNED_IN_ATTRIBUTE } from "@/providers/SignedInScript";

dayjs.extend(relativeTime);

const homeItems = nav.map((item) => ({ en: item.label, href: `/#${item.hash}`, hash: item.hash, vendorPitch: item.vendorPitch }));

const appLinks = [
  { en: "Marketplace", href: "/marketplace", icon: Store },
  { en: "Event Planners", href: "/event-planner", icon: Calendar },
  { en: "Plan your event", href: "/plan", icon: ClipboardList },
] as const;

type MenuLink = { label: string; href: string; icon: LucideIcon };

/** The account links for each kind of user: the one list both the desktop and the phone menu show. */
export function accountLinks(type: string, on: { rentals: boolean; plans: boolean }): MenuLink[] {
  const customer = type === "CUSTOMER" || type === "CLIENT";
  const byType: MenuLink[] =
    type === "VENDOR"
      ? [
          { label: "My Profile", href: "/vendor/profile", icon: LayoutDashboard },
          { label: "My Bookings", href: "/vendor/bookings", icon: BookOpen },
          { label: "Quote requests", href: "/vendor/requests", icon: Megaphone },
          ...(on.rentals ? [{ label: "Rental Stock", href: "/vendor/rentals", icon: Package }] : []),
          { label: "Earnings", href: "/vendor/earnings", icon: TrendingUp },
          { label: "Reviews", href: "/vendor/reviews", icon: Star },
          { label: "Contracts", href: "/vendor/contracts", icon: FileSignature },
          { label: "Add-ons", href: "/vendor/add-ons", icon: PlusSquare },
          { label: "Fees", href: "/vendor/add-ons?tab=fees", icon: Receipt },
          { label: "Promo codes", href: "/vendor/promos", icon: Tag },
          ...(on.plans ? [{ label: "Subscription", href: "/vendor/subscription", icon: CreditCard }] : []),
        ]
      : type === "EVENT_PLANNER"
        ? [
            { label: "My Events", href: "/event-planner/events", icon: Calendar },
            { label: "My Bookings", href: "/bookings", icon: ShoppingBag },
            { label: "My Profile", href: "/event-planner/profile", icon: LayoutDashboard },
          ]
        : customer
          ? [
              { label: "My Bookings", href: "/bookings", icon: ShoppingBag },
              { label: "Get quotes", href: "/requests", icon: Megaphone },
              { label: "Favorites", href: "/favorites", icon: Heart },
              { label: "Shared Events", href: "/my-events", icon: Calendar },
            ]
          : [];
  return [
    ...byType,
    ...(customer || type === "VENDOR" ? [{ label: "Wallet", href: "/wallet", icon: Wallet }] : []),
    { label: "Messages", href: "/chat", icon: MessageSquare },
    { label: "Settings", href: "/settings", icon: Settings },
    ...(type === "ADMIN" ? [] : [{ label: "Switch role", href: "/settings#roles", icon: Repeat }]),
  ];
}

function scrollToSection(hash: string) {
  if (hash === "home") {
    window.scrollTo({ top: 0, behavior: "smooth" });
    window.history.replaceState(null, "", "/");
    return;
  }
  const el = document.getElementById(hash);
  el?.scrollIntoView({ behavior: "smooth" });
  window.history.replaceState(null, "", `/#${hash}`);
  // replaceState doesn't fire hashchange; sections like the role tabs listen for it.
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}

interface UserInfo {
  id: string;
  name: string;
  type: string;
}

export default function Navbar() {
  const pathname = usePathname();
  const router = useRouter();
  const isHome = pathname === "/";

  const [menuOpen, setMenuOpen] = useState(false);
  const [hash, setHash] = useState("");
  const [user, setUser] = useState<UserInfo | null>(null);
  // keeps the "signed in" mark on the page in step after logging in or out without a reload (it hides
  // the home page's vendor sign-up pitches; providers/SignedInScript sets it before the first paint)
  // (it follows the login cookie, so it doesn't drop while the account is still loading)
  useEffect(() => {
    document.documentElement.toggleAttribute(SIGNED_IN_ATTRIBUTE, hasSession());
  }, [user, pathname]);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const rentalsOn = useFeature("rentals");
  // vendor plans are hidden until they launch (an admin switches the flag on)
  const plansOn = useFeatureOptIn("subscriptions") === true;
  const [bellOpen, setBellOpen] = useState(false);
  const { notifications, unread, markAsRead, markAllAsRead } = useNotifications();

  // an open menu closes on Escape, or on a click anywhere outside the two of them
  const menus = useRef<HTMLDivElement>(null);
  const anyOpen = bellOpen || userMenuOpen;
  useEffect(() => {
    if (!anyOpen) return;
    const close = () => {
      setBellOpen(false);
      setUserMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    const onPress = (e: PointerEvent) => !menus.current?.contains(e.target as Node) && close();
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPress);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPress);
    };
  }, [anyOpen]);

  useEffect(() => {
    const update = () =>
      setHash(typeof window !== "undefined" ? window.location.hash : "");
    update();
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);

  useEffect(() => {
    if (hasSession()) {
      AuthService.me()
        .then((res) => {
          if (res.data?.success) setUser(res.data.data);
        })
        .catch(() => {});
    }
  }, [pathname]);

  const handleNavClick = (
    e: React.MouseEvent<HTMLAnchorElement>,
    itemHash: string,
  ) => {
    if (pathname !== "/") return;
    e.preventDefault();
    scrollToSection(itemHash);
    setHash(itemHash === "home" ? "" : `#${itemHash}`);
    setMenuOpen(false);
  };

  const linkIsActive = (itemHash: string) => {
    if (pathname !== "/") return false;
    if (itemHash === "home") return hash === "" || hash === "#" || hash === "#home";
    return hash === `#${itemHash}`;
  };

  const handleLogout = async () => {
    // revokes the refresh token and clears the HttpOnly login cookies (and any old readable ones)
    await signOut();
    setUser(null);
    setUserMenuOpen(false);
    router.push("/");
  };

  const dashboardHref = () => {
    if (!user) return "/login";
    if (user.type === "ADMIN") return "/dashboard";
    if (user.type === "VENDOR") return "/vendor";
    if (user.type === "EVENT_PLANNER") return "/event-planner/profile";
    return "/bookings";
  };

  // Dashboard first, where it isn't one of the links below already (a customer's is My Bookings)
  const own = user ? accountLinks(user.type, { rentals: !!rentalsOn, plans: plansOn }) : [];
  const menuLinks: MenuLink[] =
    user && !own.some((l) => l.href === dashboardHref()) ? [{ label: "Dashboard", href: dashboardHref(), icon: LayoutDashboard }, ...own] : own;

  return (
    // The home hero is always dark, so the navbar over it uses its dark styling in both themes.
    <Container className={cn("mt-4 sticky top-3 z-50", isHome && "dark")}>
      <div className="glass-bar isolate flex justify-between items-center p-3 md:p-4">
        {/* Logo */}
        <Link href="/" className="flex items-center flex-shrink-0 pl-2">
          <Logo variant="horizontal" tone={isHome ? "dark" : "light"} size={44} className="dark:hidden" />
          <Logo variant="horizontal" tone="dark" size={44} className="hidden dark:inline-flex" />
        </Link>

        {/* Desktop nav */}
        <GlideNav className="hidden lg:flex items-center gap-0.5 text-base">
          {homeItems.map((item) => (
            <Link
              key={item.hash}
              href={item.href}
              onClick={(e) => handleNavClick(e, item.hash)}
              className={cn(
                item.vendorPitch && "vendor-pitch",
                "hover:text-plum-500 dark:hover:text-orchid-300 transition text-base dark:text-white relative rounded-full px-3 py-2",
                linkIsActive(item.hash)
                  ? "text-blackColor dark:text-white font-medium"
                  : "text-descriptionColor",
              )}
            >
              {item.en}
            </Link>
          ))}
          {!isHome && <span className="w-px h-4 mx-2 bg-gray-300 dark:bg-gray-600" />}
          {!isHome && appLinks.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              className={cn(
                "hover:text-plum-500 dark:hover:text-orchid-300 transition text-base dark:text-white relative rounded-full px-3 py-2 flex items-center gap-1.5",
                pathname.startsWith(item.href)
                  ? "text-primary font-medium"
                  : "text-descriptionColor",
              )}
            >
              <item.icon className="w-4 h-4" />
              {item.en}
            </Link>
          ))}
        </GlideNav>

        {/* Right side */}
        <div ref={menus} className="hidden lg:flex items-center gap-3">
          <ThemeToggle />

          {user ? (
            <>
            {/* Notification bell */}
            <div className="relative">
              <button
                onClick={() => { setBellOpen((o) => !o); setUserMenuOpen(false); }}
                className="relative p-2 rounded-full hover:bg-gray-100 dark:hover:bg-gray-800 transition text-gray-600 dark:text-gray-300"
                aria-label="Notifications"
              >
                <Bell className="w-5 h-5" />
                {unread > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 min-w-[18px] h-[18px] flex items-center justify-center rounded-full bg-red-500 text-white text-[10px] font-bold px-1 leading-none">
                    {unread > 99 ? "99+" : unread}
                  </span>
                )}
              </button>

              {bellOpen && (
                <div className="absolute right-0 mt-7 w-80 glass-menu pop-in rounded-3xl z-50 overflow-hidden">
                  {/* Header */}
                  <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100 dark:border-gray-700">
                    <span className="font-semibold text-sm text-gray-900 dark:text-white">
                      Notifications
                    </span>
                    {unread > 0 && (
                      <button
                        onClick={() => markAllAsRead()}
                        className="flex items-center gap-1 text-xs text-primary hover:opacity-80 transition font-medium"
                      >
                        <Check className="w-3.5 h-3.5" />
                        Mark all read
                      </button>
                    )}
                  </div>

                  {/* List */}
                  <div className="max-h-80 overflow-y-auto divide-y divide-gray-50 dark:divide-gray-700">
                    {notifications.length === 0 ? (
                      <div className="py-10 text-center text-sm text-gray-400">
                        <Bell className="w-7 h-7 mx-auto mb-2 opacity-30" />
                        No notifications yet
                      </div>
                    ) : (
                      notifications.slice(0, 10).map((n) => (
                        <button
                          key={n.id}
                          onClick={() => { if (!n.read_at) markAsRead(n.id); }}
                          className={cn(
                            "w-full text-left px-4 py-3 hover:bg-gray-50 dark:hover:bg-gray-700 transition flex items-start gap-3",
                            !n.read_at && "bg-primary/5 dark:bg-primary/10",
                          )}
                        >
                          {/* Sender avatar */}
                          {n.sender?.avatar ? (
                            <Image
                              src={n.sender.avatar}
                              alt={n.sender.name}
                              width={32}
                              height={32}
                              className="rounded-full w-8 h-8 object-cover flex-shrink-0 mt-0.5"
                              unoptimized
                            />
                          ) : (
                            <div className="w-8 h-8 rounded-full bg-primary flex items-center justify-center text-primary-foreground text-xs font-bold flex-shrink-0 mt-0.5">
                              {n.sender?.name?.[0]?.toUpperCase() ?? "?"}
                            </div>
                          )}
                          <div className="flex-1 min-w-0">
                            <p className="text-xs text-gray-700 dark:text-gray-300 leading-snug line-clamp-2">
                              {n.notification_event?.text ?? "New notification"}
                            </p>
                            <p className="text-[11px] text-gray-400 mt-0.5">
                              {dayjs(n.created_at).fromNow()}
                            </p>
                          </div>
                          {!n.read_at && (
                            <span className="w-2 h-2 rounded-full bg-primary flex-shrink-0 mt-1.5" />
                          )}
                        </button>
                      ))
                    )}
                  </div>

                  {/* Footer */}
                  <div className="border-t border-gray-100 dark:border-gray-700 px-4 py-2.5 text-center">
                    <Link
                      href="/notifications"
                      onClick={() => setBellOpen(false)}
                      className="text-xs font-medium text-primary hover:opacity-80 transition"
                    >
                      View all notifications
                    </Link>
                  </div>
                </div>
              )}
            </div>

            <div className="relative">
              <button
                onClick={() => { setUserMenuOpen((o) => !o); setBellOpen(false); }}
                className="flex items-center gap-2 px-4 py-2 rounded-full border border-gray-200 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800 transition text-sm font-medium text-gray-700 dark:text-gray-200"
              >
                <div className="w-7 h-7 rounded-full bg-primary flex items-center justify-center text-primary-foreground text-xs font-bold">
                  {user.name?.[0]?.toUpperCase() ?? "U"}
                </div>
                {user.name?.split(" ")[0]}
              </button>

              {userMenuOpen && (
                <div className="absolute right-0 mt-7 w-52 glass-menu pop-in rounded-3xl p-1.5 max-h-[calc(100dvh-8rem)] overflow-y-auto z-50">
                  {menuLinks.map((item) => (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={() => setUserMenuOpen(false)}
                      className="flex items-center gap-2 px-3.5 py-2.5 rounded-2xl text-sm text-gray-700 dark:text-gray-200 hover:bg-primary/10 transition"
                    >
                      <item.icon className="w-4 h-4" />
                      {item.label}
                    </Link>
                  ))}
                  <hr className="my-1 border-gray-100 dark:border-gray-700" />
                  <button
                    onClick={handleLogout}
                    className="w-full flex items-center gap-2 px-3.5 py-2.5 rounded-2xl text-sm text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 transition"
                  >
                    <LogOut className="w-4 h-4" />
                    Log out
                  </button>
                </div>
              )}
            </div>
            </>
          ) : (
            <>
              <Link
                href="/login"
                className="px-5 py-2.5 rounded-full text-sm font-medium text-gray-700 dark:text-gray-200 border border-gray-200 dark:border-gray-700 hover:bg-gray-100 dark:hover:bg-gray-800 transition"
              >
                Log in
              </Link>
              <Link
                href={isHome ? VENDOR_SIGNUP_HREF : "/register"}
                className={cn(isHome && "vendor-pitch", "bg-brand text-white font-medium px-6 py-2.5 rounded-full text-sm hover:opacity-90 transition")}
              >
                {isHome ? "List your business free" : "Sign up"}
              </Link>
            </>
          )}
        </div>

        {/* Mobile toggle */}
        <div className="flex items-center gap-2 lg:hidden">
          <ThemeToggle />
          <button
            onClick={() => setMenuOpen(!menuOpen)}
            className="text-2xl cursor-pointer"
          >
            {menuOpen ? (
              <HiX className="text-orchid-500 dark:text-orchid-300" />
            ) : (
              <HiOutlineMenu className="text-orchid-500 dark:text-orchid-300" />
            )}
          </button>
        </div>
      </div>

      {/* Mobile drawer */}
      <div
        className={cn(
          "lg:hidden fixed top-0 right-0 w-full bg-plum-950/30 backdrop-blur-sm h-dvh z-50 transition-[translate,visibility] duration-500 ease-[var(--glide)]",
          menuOpen ? "translate-x-0 visible" : "translate-x-full invisible",
        )}
      >
        <div className="w-[80%] absolute inset-y-2 p-4 right-2 max-w-[320px] rounded-3xl glass-menu overflow-y-auto">
          <div className="flex w-full justify-between items-center mb-4">
            <Link href="/" className="flex items-center">
              <Logo variant="horizontal" size={40} className="dark:hidden" />
              <Logo variant="horizontal" tone="dark" size={40} className="hidden dark:inline-flex" />
            </Link>
            <button
              aria-label="close-menu"
              className="text-orchid-500 dark:text-orchid-300"
              onClick={() => setMenuOpen(false)}
            >
              <HiX className="text-2xl" />
            </button>
          </div>

          <div className="space-y-1">
            {homeItems.map((item) => (
              <Link
                key={item.hash}
                href={item.href}
                className={cn(
                  item.vendorPitch && "vendor-pitch",
                  "block text-sm py-2.5 px-3 rounded-xl dark:text-white",
                  linkIsActive(item.hash)
                    ? "text-primary font-medium bg-primary/5"
                    : "text-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800 dark:text-gray-200",
                )}
                onClick={(e) => {
                  handleNavClick(e, item.hash);
                  setMenuOpen(false);
                }}
              >
                {item.en}
              </Link>
            ))}

            <div className="pt-2 pb-1">
              <p className="text-xs font-medium text-gray-400 uppercase tracking-wide px-3 mb-1">
                Explore
              </p>
              {appLinks.map((item) => (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMenuOpen(false)}
                  className={cn(
                    "flex items-center gap-2 text-sm py-2.5 px-3 rounded-xl",
                    pathname.startsWith(item.href)
                      ? "text-primary font-medium bg-primary/5"
                      : "text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800",
                  )}
                >
                  <item.icon className="w-4 h-4" />
                  {item.en}
                </Link>
              ))}
            </div>

            {user ? (
              <div className="pt-2 border-t border-gray-100 dark:border-gray-700 space-y-1">
                <p className="text-xs font-medium text-gray-400 uppercase tracking-wide px-3 mb-1">
                  Account
                </p>
                {menuLinks.map((item) => (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => setMenuOpen(false)}
                    className="flex items-center gap-2 text-sm py-2.5 px-3 rounded-xl text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800"
                  >
                    <item.icon className="w-4 h-4" />
                    {item.label}
                  </Link>
                ))}
                <Link
                  href="/notifications"
                  onClick={() => setMenuOpen(false)}
                  className="flex items-center gap-2 text-sm py-2.5 px-3 rounded-xl text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800"
                >
                  <Bell className="w-4 h-4" />
                  Notifications
                  {unread > 0 && (
                    <span className="ml-auto min-w-[18px] h-[18px] flex items-center justify-center rounded-full bg-red-500 text-white text-[10px] font-bold px-1">
                      {unread > 99 ? "99+" : unread}
                    </span>
                  )}
                </Link>
                <button
                  onClick={() => { handleLogout(); setMenuOpen(false); }}
                  className="w-full flex items-center gap-2 text-sm py-2.5 px-3 rounded-xl text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20"
                >
                  <LogOut className="w-4 h-4" />
                  Log out
                </button>
              </div>
            ) : (
              <div className="pt-4 flex flex-col gap-2">
                <Link
                  href="/login"
                  onClick={() => setMenuOpen(false)}
                  className="w-full text-center py-2.5 rounded-xl border border-gray-200 dark:border-gray-700 text-sm font-medium text-gray-700 dark:text-gray-300"
                >
                  Log in
                </Link>
                <Link
                  href="/register"
                  onClick={() => setMenuOpen(false)}
                  className="w-full text-center py-2.5 rounded-xl bg-brand text-white text-sm font-medium"
                >
                  Sign up
                </Link>
              </div>
            )}
          </div>
        </div>
      </div>
    </Container>
  );
}
