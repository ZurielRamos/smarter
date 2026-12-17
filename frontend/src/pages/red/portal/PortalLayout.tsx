import { Link, Navigate, Outlet, useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Globe, Loader2, MessagesSquare, MonitorSmartphone, Save } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { Spinner, primaryButton } from "@/components/FormKit";
import { PortalConfigProvider, usePortalConfig } from "./PortalConfigContext";

const navItems = [
  { key: "plataforma", path: "", icon: <MonitorSmartphone className="h-4.5 w-4.5" />, label: "Plataforma de encuestadores", description: "Sitio externo que se conecta por API: ahí las personas se registran, crean su contraseña e inician sesión" },
  { key: "comunicacion", path: "comunicacion", icon: <MessagesSquare className="h-4.5 w-4.5" />, label: "Comunicación", description: "Canales de correo y WhatsApp, y la plantilla de cada mensaje" },
];

/**
 * Módulo Portal de la organización (/:slug/red/portal). Smarter no tiene portal propio: aquí solo se configura la
 * plataforma externa que se conecta por API (dominio) y la comunicación (canales y plantillas de sus mensajes).
 */
export function PortalLayout() {
  const { slug } = useParams();
  const { user } = useAuth();
  const role = user?.tenantRoles.find((tr) => tr.tenant.slug === slug);
  const canAdmin = !!user?.isSuperAdmin || role?.role === "owner" || role?.role === "admin";
  if (user && (!role?.tenant.isOrganization || !canAdmin) && !user.isSuperAdmin) return <Navigate to={`/${slug}`} replace />;
  return (
    <PortalConfigProvider tenantId={role?.tenantId ?? ""}>
      <Frame />
    </PortalConfigProvider>
  );
}

function Frame() {
  const { slug } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { cfg, save, saving, dirty } = usePortalConfig();
  const active = navItems.find((n) => n.path && location.pathname.endsWith(`/portal/${n.path}`)) ?? navItems[0];

  return (
    <div className="h-full flex flex-col overflow-hidden">
      <div className="flex-1 flex overflow-hidden rounded-xl border border-border bg-card min-w-0">
        <nav aria-label="Secciones del portal" className="w-12 border-r border-border flex flex-col items-center py-3 gap-1 shrink-0 bg-muted/50">
          {navItems.map((item) => (
            <div key={item.key} className="relative group/tip">
              <button
                type="button"
                aria-label={item.label}
                aria-current={active.key === item.key ? "page" : undefined}
                onClick={() => navigate(`/${slug}/red/portal${item.path ? `/${item.path}` : ""}`)}
                className={`p-2.5 rounded-lg transition-colors ${
                  active.key === item.key ? "bg-brand-100 text-brand-700 dark:bg-brand-700 dark:text-brand-100" : "text-muted-foreground hover:text-foreground hover:bg-muted"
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
          <div className="flex flex-wrap items-center gap-3 border-b border-border px-5 py-3">
            <Link to={`/${slug}/red`} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted" aria-label="Volver a Red de personas">
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <div>
              <h1 className="flex items-center gap-2 text-base font-semibold text-foreground">
                <Globe className="h-4 w-4 text-muted-foreground" /> Portal · {active.label}
              </h1>
              <p className="text-xs text-muted-foreground">{active.description}</p>
            </div>
            <div className="ml-auto flex items-center gap-3">
              {dirty && <span className="text-xs text-amber-700">Cambios sin guardar</span>}
              <button type="button" className={primaryButton} disabled={saving || !cfg} onClick={save}>
                {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />} Guardar
              </button>
            </div>
          </div>
          <div className="flex-1 overflow-y-auto p-5">
            <div className="mx-auto max-w-2xl space-y-4">{cfg ? <Outlet /> : <Spinner />}</div>
          </div>
        </div>
      </div>
    </div>
  );
}
