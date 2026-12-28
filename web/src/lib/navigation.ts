import {
  Activity,
  BarChart3,
  FileText,
  Key,
  MessageSquare,
  Server,
  Shield,
  UserPlus,
  Users,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  to: "/" | "/logs" | "/analytics" | "/playground" | "/providers" | "/keys" | "/teams" | "/users" | "/audit";
  label: string;
  /** Browser tab name when it differs from the page title. */
  tab?: string;
  icon: LucideIcon;
  admin?: boolean;
}

export const navGroups: Array<{ label: string; items: NavItem[] }> = [
  {
    label: "Observe",
    items: [
      { to: "/", label: "Overview", icon: Activity },
      { to: "/logs", label: "Request Logs", tab: "Logs", icon: FileText },
      { to: "/analytics", label: "Analytics", icon: BarChart3 },
    ],
  },
  {
    label: "Gateway",
    items: [
      { to: "/playground", label: "Playground", icon: MessageSquare },
      { to: "/providers", label: "Models & Providers", tab: "Providers", icon: Server },
    ],
  },
  {
    label: "Access",
    items: [
      { to: "/keys", label: "Virtual Keys", icon: Key },
      { to: "/teams", label: "Teams", icon: Users },
      { to: "/users", label: "Users & Invites", icon: UserPlus, admin: true },
      { to: "/audit", label: "Audit Logs", icon: Shield, admin: true },
    ],
  },
];

export const navItems = navGroups.flatMap((group) => group.items);
