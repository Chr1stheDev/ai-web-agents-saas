import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'AI Web Agents',
  description: 'AI agents that watch websites and deliver leads with screenshot evidence.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
