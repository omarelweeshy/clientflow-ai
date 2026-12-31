import type { Metadata } from "next";
import "./globals.css";
import DemoBanner from "@/components/DemoBanner";
export const metadata: Metadata = {
  title: { default: "ClientFlow AI", template: "%s · ClientFlow AI" },
  description:
    "Reads new enquiries, scores them and drafts a reply for you to approve.",
};
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body
        className={
          process.env.NEXT_PUBLIC_DEMO_MODE === "true"
            ? "demo-active"
            : undefined
        }
      >
        <a className="skip" href="#main">
          Skip to content
        </a>
        <DemoBanner />
        {children}
      </body>
    </html>
  );
}
