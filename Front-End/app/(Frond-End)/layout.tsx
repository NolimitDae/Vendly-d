import CustomToastContainer from "@/components/CustomToast/CustomToastContainer";
import Footer from "@/components/Footer";
import Navbar from "@/components/Navbar";
import { ThemeProvider } from "@/providers/ThemeProvider";
import { ThemeScript } from "@/providers/ThemeScript";
import { SignedInScript } from "@/providers/SignedInScript";
import { NotificationProvider } from "@/providers/NotificationProvider";
import { OnboardingProvider } from "@/providers/OnboardingProvider";
import OnboardingPopup from "@/components/onboarding/OnboardingPopup";
import FileViewerHost from "@/components/shared/FileViewerHost";
import { Plus_Jakarta_Sans } from "next/font/google";
import "../globals.css";

const jakarta = Plus_Jakarta_Sans({ subsets: ["latin"] });

export default function FrontEndLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <ThemeScript />
        <SignedInScript />
      </head>
      <body className={`${jakarta.className} page-bg`}>
        <ThemeProvider>
          <NotificationProvider>
            <OnboardingProvider>
              <Navbar />
              {children}
              <OnboardingPopup />
              <FileViewerHost />
              <CustomToastContainer />
              <div className="bg-white/60 dark:bg-black/20">
                <Footer />
              </div>
            </OnboardingProvider>
          </NotificationProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}