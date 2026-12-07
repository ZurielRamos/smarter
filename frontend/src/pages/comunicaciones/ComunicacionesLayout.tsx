import { Outlet, useParams, useNavigate, useLocation } from "react-router-dom";
import { MessageSquare, Inbox, Megaphone, Radio, FileText, Bot, Workflow } from "lucide-react";

export function ComunicacionesLayout() {
  const { slug } = useParams();
  const navigate = useNavigate();
  const location = useLocation();

  const activeView = (() => {
    const path = location.pathname;
    if (path.includes("/etiquetas")) return "etiquetas";
    if (path.includes("/campanas")) return "campanas";
    if (path.includes("/canales")) return "canales";
    if (path.includes("/plantillas")) return "plantillas";
    if (path.includes("/bots")) return "bots";
    if (path.includes("/flujos")) return "flujos";
    return "conversaciones";
  })();

  const navItems = [
    { key: "conversaciones", path: "conversaciones", icon: <MessageSquare className="h-4.5 w-4.5" />, label: "Conversaciones" },
    {
      key: "etiquetas",
      path: "etiquetas",
      icon: (
        <svg className="h-4.5 w-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" /><line x1="7" y1="7" x2="7.01" y2="7" />
        </svg>
      ),
      label: "Etiquetas",
    },
    { key: "canales", path: "canales", icon: <Radio className="h-4.5 w-4.5" />, label: "Canales" },
    { key: "campanas", path: "campanas", icon: <Megaphone className="h-4.5 w-4.5" />, label: "Campañas" },
    { key: "plantillas", path: "plantillas", icon: <FileText className="h-4.5 w-4.5" />, label: "Plantillas" },
    { key: "bots", path: "bots", icon: <Bot className="h-4.5 w-4.5" />, label: "Bots" },
    { key: "flujos", path: "flujos", icon: <Workflow className="h-4.5 w-4.5" />, label: "Flujos" },
  ];

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Main layout */}
      <div className="flex-1 flex overflow-hidden rounded-t-xl border border-border bg-card min-w-0">
        {/* Icon sidebar */}
        <div className="w-12 border-r border-border flex flex-col items-center py-3 gap-1 shrink-0 bg-muted/50">
          {navItems.map((item) => (
            <div key={item.key} className="relative group/tip">
              <button
                onClick={() => navigate(`/${slug}/comunicaciones/${item.path}`)}
                className={`p-2.5 rounded-lg transition-colors ${activeView === item.key ? "bg-brand-100 text-brand-700 dark:bg-brand-700 dark:text-brand-100" : "text-muted-foreground hover:text-foreground hover:bg-muted"}`}
              >
                {item.icon}
              </button>
              <span className="absolute left-full top-1/2 -translate-y-1/2 ml-2 px-2 py-1 rounded-md bg-gray-900 dark:bg-gray-700 text-white text-[10px] whitespace-nowrap opacity-0 group-hover/tip:opacity-100 pointer-events-none transition-opacity duration-150 z-50">
                {item.label}
              </span>
            </div>
          ))}
          <div className="relative group/tip mt-auto">
            <button
              onClick={() => navigate(`/${slug}/inboxes`)}
              className="p-2.5 rounded-lg transition-colors text-muted-foreground hover:text-foreground hover:bg-muted"
            >
              <Inbox className="h-4.5 w-4.5" />
            </button>
            <span className="absolute left-full top-1/2 -translate-y-1/2 ml-2 px-2 py-1 rounded-md bg-gray-900 dark:bg-gray-700 text-white text-[10px] whitespace-nowrap opacity-0 group-hover/tip:opacity-100 pointer-events-none transition-opacity duration-150 z-50">
              Bandejas
            </span>
          </div>
        </div>

        {/* Content area — child routes render here */}
        <Outlet />
      </div>
    </div>
  );
}
