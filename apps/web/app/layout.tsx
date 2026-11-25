import './globals.css';
import { GeistMono } from 'geist/font/mono';
import { GeistSans } from 'geist/font/sans';
import type { Metadata } from 'next';
import { ThemeProvider } from 'next-themes';
import { headers } from 'next/headers';
import { cn } from '@/lib/utils';

export const metadata: Metadata = { title: 'Hookline' };

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // Reading the request also makes every page render per request, which a nonce needs.
  const nonce = (await headers()).get('x-nonce') ?? '';

  return (
    // next-themes sets the theme class before React loads.
    <html
      lang="en"
      suppressHydrationWarning
      className={cn('font-sans antialiased', GeistSans.variable, GeistMono.variable)}
    >
      <body>
        {/* Light unless the user picks dark. The system setting is not followed. */}
        {/*
          No disableTransitionOnChange: it adds a style element in the browser, with the
          nonce of the latest render. After a client navigation that is no longer the
          document's nonce, so the policy blocks the element.
        */}
        <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false} nonce={nonce}>
          {children}
        </ThemeProvider>
      </body>
    </html>
  );
}
