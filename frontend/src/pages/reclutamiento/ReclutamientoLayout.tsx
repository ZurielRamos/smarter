import { Navigate, Outlet, useLocation, useNavigate, useParams } from "react-router-dom";
import { Gauge, HelpCircle, LayoutTemplate, PhoneCall, ShieldCheck, SlidersHorizontal, Table2, Tags, UserPlus } from "lucide-react";
import { useAuth } from "@/context/AuthContext";

const navItems = [
  { key: "proyecto", path: "proyecto", icon: <SlidersHorizontal className="h-4.5 w-4.5" />, label: "General" },
  { key: "encuestas", path: "encuestas", icon: <Table2 className="h-4.5 w-4.5" />, label: "Encuestas" },
  { key: "calidad", path: "calidad", icon: <ShieldCheck className="h-4.5 w-4.5" />, label: "Calidad" },
  { key: "validacion", path: "validacion", icon: <PhoneCall className="h-4.5 w-4.5" />, label: "Validación telefónica" },
  { key: "encuestadores", path: "encuestadores", icon: <Gauge className="h-4.5 w-4.5" />, label: "Encuestadores" },
  { key: "segmentos", path: "segmentos", icon: <Tags className="h-4.5 w-4.5" />, label: "Segmentos" },
  { key: "invitar", path: "invitar", icon: <UserPlus className="h-4.5 w-4.5" />, label: "Invitar desde la base central" },
  { key: "preguntas", path: "preguntas", icon: <HelpCircle className="h-4.5 w-4.5" />, label: "Preguntas frecuentes" },
  { key: "landing", path: "landing", icon: <LayoutTemplate className="h-4.5 w-4.5" />, label: "Landing" },
];

/**
 * Marco del módulo Reclutamiento: barra de iconos con sus secciones.
 * La cuenta debe tener el módulo activo y la persona ser owner/admin (el backend
 * también lo exige); si no, se redirige al dashboard.
 */
export function ReclutamientoLayout() {
  const { slug } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();
  const tenantRole = user?.tenantRoles.find((tr) => tr.tenant.slug === slug);
  const enabled = !!tenantRole?.tenant.features?.reclutamiento;
  const isAdmin = tenantRole?.role === "owner" || tenantRole?.role === "admin";

  if (user && !user.isSuperAdmin && (!enabled || !isAdmin)) {
    return <Navigate to={`/${slug}`} replace />;
  }

  const activeView = navItems.find((n) => location.pathname.endsWith(`/${n.path}`))?.key ?? "proyecto";

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div className="flex-1 flex overflow-hidden rounded-xl border border-border bg-card min-w-0">
        <nav aria-label="Secciones del proyecto" className="w-12 border-r border-border flex flex-col items-center py-3 gap-1 shrink-0 bg-muted/50">
          {navItems.map((item) => (
            <div key={item.key} className="relative group/tip">
              <button
                type="button"
                aria-label={item.label}
                aria-current={activeView === item.key ? "page" : undefined}
                onClick={() => navigate(`/${slug}/reclutamiento/${item.path}`)}
                className={`p-2.5 rounded-lg transition-colors ${
                  activeView === item.key
                    ? "bg-brand-100 text-brand-700 dark:bg-brand-700 dark:text-brand-100"
                    : "text-muted-foreground hover:text-foreground hover:bg-muted"
                }`}
              >
                {item.icon}
              </button>
              <span className="absolute left-full top-1/2 -translate-y-1/2 ml-2 px-2 py-1 rounded-md bg-gray-900 dark:bg-gray-700 text-white text-[10px] whitespace-nowrap opacity-0 group-hover/tip:opacity-100 pointer-events-none transition-opacity duration-150 z-50">
                {item.label}
              </span>
            </div>
          ))}
        </nav>
        <div className="flex-1 min-w-0 overflow-hidden flex flex-col">
          <Outlet />
        </div>
      </div>
    </div>
  );
}
