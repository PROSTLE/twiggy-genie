import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import '@fontsource/mukta/400.css';
import '@fontsource/mukta/600.css';
import '@fontsource-variable/baloo-2/index.css';
import './globals.css';

export const metadata: Metadata = {
  title: 'Twiggy Genie',
  description: 'Order food by asking for it. Genie knows your diet and allergies, and never orders without your yes.',
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#ffffff', interactiveWidget: 'resizes-content' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-IN">
      <body>{children}</body>
    </html>
  );
}
