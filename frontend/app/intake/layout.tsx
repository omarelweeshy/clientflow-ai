import type { Metadata } from "next";
export const metadata: Metadata = {
  title: "Send an enquiry",
  description: "Tell us about your project. It takes about 3 minutes.",
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
