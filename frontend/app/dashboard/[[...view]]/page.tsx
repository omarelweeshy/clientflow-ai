import type { Metadata } from "next";
import Dashboard from "@/components/Dashboard";
type Props = { params: Promise<{ view?: string[] }> };
const titles: Record<string, string> = {
  pipeline: "Lead pipeline",
  leads: "Lead",
  approvals: "Approval queue",
  runs: "Automation runs",
  settings: "Settings",
};
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { view } = await params;
  return { title: titles[view?.[0] ?? ""] ?? "Overview" };
}
export default async function Page({ params }: Props) {
  const { view } = await params;
  return <Dashboard view={view || []} />;
}
