import "./globals.css";

export const metadata = { title: "Glowleaf creator outreach", description: "Roster in, every invitation resolved, one summary out." };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
