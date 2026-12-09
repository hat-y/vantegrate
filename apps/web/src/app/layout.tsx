import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Vantegrate OS",
  description: "Consola de administración multitenant Vantegrate OS",
};

import { ToastProvider } from "@/core/components/ui/Toast";
import { Providers } from "./providers";

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es" className="h-full antialiased" suppressHydrationWarning>
      <body className="min-h-full flex flex-col" suppressHydrationWarning>
        <Providers>
          <ToastProvider>{children}</ToastProvider>
        </Providers>
      </body>
    </html>
  );
}
