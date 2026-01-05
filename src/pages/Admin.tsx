import { useMemo, useState } from "react";
import {
  LayoutDashboard,
  Flag,
  Sparkles,
  Activity,
  Users,
  ClipboardList,
  DollarSign,
  Search,
} from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAdminRole, AdminRole } from "@/hooks/useAdminRole";
import { PageHeader } from "@/components/PageHeader";
import { TabNav } from "@/components/TabNav";
import { LoadingScreen } from "@/components/LoadingScreen";
import { OverviewTab } from "@/components/admin/OverviewTab";
import { FlagsTab } from "@/components/admin/FlagsTab";
import { PipelineStylesTab } from "@/components/admin/PipelineStylesTab";
import { TelemetryTab } from "@/components/admin/TelemetryTab";
import { ProfitTab } from "@/components/admin/ProfitTab";
import { UsersTab } from "@/components/admin/UsersTab";
import { AuditTab } from "@/components/admin/AuditTab";
import { LookupTab } from "@/components/admin/LookupTab";

type TabId = "overview" | "flags" | "styles" | "telemetry" | "profit" | "users" | "audit" | "lookup";

interface TabConfig {
  id: TabId;
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
  minRole: AdminRole;
  description: string;
}

const ROLE_HIERARCHY: Record<AdminRole, number> = {
  viewer: 1,
  admin: 2,
  super_admin: 3,
};

const TABS: TabConfig[] = [
  { id: "overview", label: "Overview", Icon: LayoutDashboard, minRole: "viewer", description: "System health and key metrics" },
  { id: "lookup", label: "Lookup", Icon: Search, minRole: "viewer", description: "Search users and projects" },
  { id: "flags", label: "Flags", Icon: Flag, minRole: "viewer", description: "Feature flag management" },
  { id: "styles", label: "Pipeline & Styles", Icon: Sparkles, minRole: "viewer", description: "Video pipeline and creative styles" },
  { id: "telemetry", label: "Telemetry", Icon: Activity, minRole: "viewer", description: "Usage analytics and events" },
  { id: "profit", label: "Profit", Icon: DollarSign, minRole: "viewer", description: "Compute costs and margin controls" },
  { id: "users", label: "Users", Icon: Users, minRole: "super_admin", description: "Admin user management" },
  { id: "audit", label: "Audit", Icon: ClipboardList, minRole: "viewer", description: "Action history and logs" },
];

export default function Admin() {
  const { role, isLoading } = useAdminRole();
  const [activeTab, setActiveTab] = useState<TabId>("overview");

  const visibleTabs = useMemo(() => {
    const userLevel = role ? ROLE_HIERARCHY[role] : 0;
    return TABS.filter((t) => userLevel >= ROLE_HIERARCHY[t.minRole]);
  }, [role]);

  const allowedTabIds = new Set(visibleTabs.map((t) => t.id));
  const safeActiveTab: TabId = allowedTabIds.has(activeTab)
    ? activeTab
    : visibleTabs[0]?.id ?? "overview";

  const activeTabConfig = TABS.find(t => t.id === safeActiveTab);

  if (isLoading) {
    return <LoadingScreen />;
  }

  if (!role) return null;

  return (
    <div className="min-h-dvh bg-background flex flex-col relative overflow-hidden">
      <div className="absolute -top-40 -right-40 w-96 h-96 bg-gradient-to-br from-primary/8 to-accent-vibrant/5 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute -bottom-40 -left-40 w-80 h-80 bg-gradient-to-tr from-primary/5 to-transparent rounded-full blur-3xl pointer-events-none" />

      <PageHeader
        title="Admin"
        badge={role.replace("_", " ")}
        backTo="/dashboard"
      />

      <TabNav
        tabs={visibleTabs.map((tab) => ({
          id: tab.id,
          label: tab.label,
          icon: <tab.Icon className="h-4 w-4" />,
        }))}
        activeTab={safeActiveTab}
        onTabChange={(id) => setActiveTab(id as TabId)}
      />

      <main className="flex-1 relative">
        <div className="container-mobile py-6 sm:py-8">
          <div className="mb-6 animate-fade-in-up">
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
              {activeTabConfig?.label}
            </h2>
            <p className="text-sm text-muted-foreground mt-1">
              {activeTabConfig?.description}
            </p>
          </div>

          <Tabs value={safeActiveTab} onValueChange={(v) => setActiveTab(v as TabId)} className="animate-fade-in">
            <TabsList className="hidden">
              {visibleTabs.map((tab) => (
                <TabsTrigger key={tab.id} value={tab.id}>
                  {tab.label}
                </TabsTrigger>
              ))}
            </TabsList>

            <TabsContent value="overview" className="mt-0">
              <OverviewTab />
            </TabsContent>

            <TabsContent value="lookup" className="mt-0">
              <LookupTab />
            </TabsContent>

            <TabsContent value="flags" className="mt-0">
              <FlagsTab />
            </TabsContent>

            <TabsContent value="styles" className="mt-0">
              <PipelineStylesTab />
            </TabsContent>

            <TabsContent value="telemetry" className="mt-0">
              <TelemetryTab />
            </TabsContent>

            <TabsContent value="profit" className="mt-0">
              <ProfitTab />
            </TabsContent>

            <TabsContent value="users" className="mt-0">
              <UsersTab />
            </TabsContent>

            <TabsContent value="audit" className="mt-0">
              <AuditTab />
            </TabsContent>
          </Tabs>
        </div>
      </main>

      <div className="safe-bottom" />
    </div>
  );
}
