import { TabBar } from "@/components/TabBar";
import { SyncStatus } from "@/components/SyncStatus";
import { TabsMain } from "@/components/TabsMain";
import { RestTimer } from "@/components/RestTimer";

export default function TabsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <SyncStatus />
      <TabsMain>{children}</TabsMain>
      <RestTimer dock />
      <TabBar />
    </>
  );
}
