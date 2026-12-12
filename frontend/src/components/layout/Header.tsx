import { useParams } from "react-router-dom";
import { LayoutDashboard, MessagesSquare, Users, ClipboardList, GraduationCap, Workflow, UserCheck, Building2, FolderKanban, Network, Globe, type LucideIcon } from "lucide-react";
import { Sidebar, type SidebarItem } from "./Sidebar";
import { useAuth } from "@/context/AuthContext";
import { TENANT_MODULES, isModuleEnabled } from "@/config/modules";

const MODULE_ICONS: Record<string, LucideIcon> = {
  dashboard: LayoutDashboard,
  comunicaciones: MessagesSquare,
  contactos: Users,
  companies: Building2,
  encuestas: ClipboardList,
  cursos: GraduationCap,
  automatizaciones: Workflow,
  reclutamiento: UserCheck,
};
/** Iconos de las opciones propias de un módulo (ver `navItems` en config/modules.ts). */
const NAV_ITEM_ICONS: Record<string, LucideIcon> = {
  proyecto: FolderKanban,
};

/** Navegación principal del tenant (sidebar izquierdo de iconos). */
export function Header() {
  const { slug } = useParams();
  const { user } = useAuth();

  // Features del tenant actual gobiernan qué módulos se muestran en la nav.
  const currentTenant = user?.tenantRoles.find((tr) => tr.tenant.slug === slug)?.tenant;
  const features = currentTenant?.features ?? null;

  // Las opciones de Reclutamiento son solo para owner/admin (el backend también lo exige).
  const role = user?.tenantRoles.find((tr) => tr.tenant.slug === slug)?.role;
  const canAdmin = !!user?.isSuperAdmin || role === "owner" || role === "admin";
  const items: SidebarItem[] = TENANT_MODULES.filter((m) => isModuleEnabled(m, features)).flatMap((m): SidebarItem[] => {
    if (m.navItems) {
      if (!canAdmin) return [];
      return m.navItems.map((n) => ({
        to: n.path ? `/${slug}/${m.path}/${n.path}` : `/${slug}/${m.path}`,
        label: n.label,
        icon: NAV_ITEM_ICONS[n.key] ?? MODULE_ICONS[m.key] ?? LayoutDashboard,
      }));
    }
    return [
      {
        to: m.path ? `/${slug}/${m.path}` : `/${slug}`,
        label: m.label,
        icon: MODULE_ICONS[m.key] ?? LayoutDashboard,
        end: !m.path,
      },
    ];
  });

  // Organización: la red de personas (base central) para owner/admin.
  if (currentTenant?.isOrganization && canAdmin) {
    items.push({ to: `/${slug}/red`, label: "Red de personas", icon: Network, end: true });
    items.push({ to: `/${slug}/red/portal`, label: "Portal", icon: Globe });
  }
  return <Sidebar id="tenant" items={items} />;
}
