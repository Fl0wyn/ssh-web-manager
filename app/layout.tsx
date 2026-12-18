import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "SSH Web Manager",
  description: "Gestionnaire de connexions SSH avec terminal web",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="fr" suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `
              try {
                var media = window.matchMedia("(prefers-color-scheme: dark)");
                var apply = function (matches) {
                  document.documentElement.classList.toggle("dark", matches);
                };
                apply(media.matches);
                media.addEventListener("change", function (e) { apply(e.matches); });
                // Sous Wails (fenêtre translucide + backdrop Mica natif), le fond
                // CSS doit être transparent pour laisser voir le vrai Mica.
                if (location.protocol === "wails:" || location.hostname === "wails.localhost") {
                  document.documentElement.classList.add("native-mica");
                }
              } catch (e) {}
            `,
          }}
        />
      </head>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased h-full`}
      >
        {children}
      </body>
    </html>
  );
}
