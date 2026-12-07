import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { Briefcase, Loader2, LogOut, Mail, Phone, UserRound } from "lucide-react";
import { PhonePortalInput } from "@/pages/cursos/PhonePortalInput";
import { orgPortalApi, portalError, type OrgPortalDashboard, type OrgPortalInfo, type PortalChannel } from "@/services/orgPortal";

const tokenKey = (slug: string) => `org-portal:${slug}`;
const input =
  "w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 placeholder:text-gray-400 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500";
const button =
  "inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-600 disabled:cursor-not-allowed disabled:opacity-50";
const fmtDate = (d: string | null) => (d ? new Date(d).toLocaleDateString("es-CO", { day: "numeric", month: "short", year: "numeric" }) : null);
const STATUS_STYLE: Record<string, string> = {
  contract_signed: "bg-emerald-50 text-emerald-700",
  active: "bg-emerald-50 text-emerald-700",
  contract_sent: "bg-amber-50 text-amber-700",
  registered: "bg-blue-50 text-blue-700",
  invited: "bg-gray-100 text-gray-600",
  withdrawn: "bg-gray-100 text-gray-500",
};

/** Portal público de la organización para sus encuestadores (ruta /portal/:slug). */
export function OrgPortal() {
  const { slug = "" } = useParams();
  const [info, setInfo] = useState<OrgPortalInfo | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [dashboard, setDashboard] = useState<OrgPortalDashboard | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    orgPortalApi
      .info(slug)
      .then(setInfo)
      .catch(() => setNotFound(true));
    const token = localStorage.getItem(tokenKey(slug));
    if (!token) {
      setChecking(false);
      return;
    }
    orgPortalApi
      .me(slug, token)
      .then(setDashboard)
      .catch(() => localStorage.removeItem(tokenKey(slug)))
      .finally(() => setChecking(false));
  }, [slug]);

  const logout = () => {
    localStorage.removeItem(tokenKey(slug));
    setDashboard(null);
  };

  if (notFound) return <Shell><p className="text-center text-sm text-gray-600">Este portal no existe.</p></Shell>;
  if (!info || checking) {
    return (
      <Shell>
        <div className="flex justify-center py-10">
          <Loader2 className="h-5 w-5 animate-spin text-gray-400" />
        </div>
      </Shell>
    );
  }
  return (
    <Shell info={info} onLogout={dashboard ? logout : undefined}>
      {dashboard ? (
        <Dashboard data={dashboard} />
      ) : (
        <Login
          slug={slug}
          info={info}
          onDone={(token, d) => {
            localStorage.setItem(tokenKey(slug), token);
            setDashboard(d);
          }}
        />
      )}
    </Shell>
  );
}

function Shell({ info, onLogout, children }: { info?: OrgPortalInfo; onLogout?: () => void; children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-gray-50">
      <header className="border-b border-gray-200 bg-white">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-3">
          {info?.iconPath && <img src={info.iconPath} alt="" className="h-8 w-8 rounded-md object-cover" />}
          <span className="text-sm font-semibold text-gray-900">{info?.name ?? ""}</span>
          {onLogout && (
            <button type="button" onClick={onLogout} className="ml-auto inline-flex items-center gap-1.5 text-xs text-gray-500 hover:text-gray-800">
              <LogOut className="h-3.5 w-3.5" /> Salir
            </button>
          )}
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-8">{children}</main>
    </div>
  );
}

function Login({ slug, info, onDone }: { slug: string; info: OrgPortalInfo; onDone: (token: string, d: OrgPortalDashboard) => void }) {
  const [channel, setChannel] = useState<PortalChannel>(info.channels[0] ?? "email");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState({ national: "", e164: "" });
  const [otp, setOtp] = useState<{ otpId: string; masked: string } | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const destination = channel === "email" ? email.trim() : phone.e164;

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await orgPortalApi.request(slug, channel, destination);
      setOtp({ otpId: r.otpId, masked: r.maskedDestination });
      setCode("");
    } catch (e) {
      setError(portalError(e, "No se pudo enviar el código"));
    } finally {
      setBusy(false);
    }
  };
  const verify = async () => {
    if (!otp) return;
    setBusy(true);
    setError(null);
    try {
      const { portalToken, ...d } = await orgPortalApi.verify(slug, otp.otpId, code.trim());
      onDone(portalToken, d);
    } catch (e) {
      setError(portalError(e, "No se pudo verificar el código"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-sm rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
      <h1 className="text-lg font-semibold text-gray-900">{info.title}</h1>
      <p className="mt-1 text-sm text-gray-600">{info.welcome}</p>
      {!otp ? (
        <div className="mt-5 space-y-3">
          {info.channels.length > 1 && (
            <div className="grid grid-cols-2 gap-2">
              {info.channels.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setChannel(c)}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium ${channel === c ? "border-blue-500 bg-blue-50 text-blue-700" : "border-gray-300 text-gray-600"}`}
                >
                  {c === "email" ? <Mail className="h-3.5 w-3.5" /> : <Phone className="h-3.5 w-3.5" />}
                  {c === "email" ? "Correo" : "WhatsApp"}
                </button>
              ))}
            </div>
          )}
          {channel === "email" ? (
            <input className={input} type="email" placeholder="tu@correo.com" value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={(e) => e.key === "Enter" && destination && send()} />
          ) : (
            <PhonePortalInput value={phone.national} onChange={(v) => setPhone({ national: v.national, e164: v.e164 })} onEnter={() => destination && send()} primary="#1d4ed8" />
          )}
          <button type="button" className={button} disabled={busy || !destination} onClick={send}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />} Enviar código
          </button>
        </div>
      ) : (
        <div className="mt-5 space-y-3">
          <p className="text-sm text-gray-700">Enviamos un código a <b>{otp.masked}</b>. Escríbelo aquí:</p>
          <input
            className={`${input} text-center text-lg tracking-[0.4em]`}
            inputMode="numeric"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            onKeyDown={(e) => e.key === "Enter" && code.length === 6 && verify()}
            autoFocus
          />
          <button type="button" className={button} disabled={busy || code.length !== 6} onClick={verify}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" />} Ingresar
          </button>
          <button type="button" className="w-full text-xs text-gray-500 hover:text-gray-800" onClick={() => setOtp(null)}>
            Usar otro correo o teléfono
          </button>
        </div>
      )}
      {error && <p className="mt-3 rounded-lg bg-red-50 p-3 text-xs text-red-700">{error}</p>}
    </div>
  );
}

function Dashboard({ data }: { data: OrgPortalDashboard }) {
  const p = data.person;
  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-gray-900">Hola{p.name ? `, ${p.name.split(" ")[0]}` : ""}</h1>
        <p className="text-sm text-gray-600">Estos son tus datos y los proyectos en los que participas.</p>
      </div>
      <section className="rounded-2xl border border-gray-200 bg-white">
        <h2 className="flex items-center gap-2 border-b border-gray-100 px-5 py-3 text-sm font-semibold text-gray-900">
          <Briefcase className="h-4 w-4 text-gray-400" /> Mis proyectos
        </h2>
        {data.projects.length === 0 ? (
          <p className="px-5 py-4 text-sm text-gray-500">Aún no tienes proyectos.</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {data.projects.map((m, i) => (
              <li key={`${m.name}-${i}`} className="flex flex-wrap items-center gap-3 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-gray-900">{m.name}</p>
                  <p className="text-xs text-gray-500">
                    {[m.contractType, m.contractAcceptedAt ? `Contrato aceptado el ${fmtDate(m.contractAcceptedAt)}` : null].filter(Boolean).join(" · ") || `Desde ${fmtDate(m.joinedAt)}`}
                  </p>
                </div>
                <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${STATUS_STYLE[m.status] ?? "bg-gray-100 text-gray-600"}`}>{m.statusLabel}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="rounded-2xl border border-gray-200 bg-white">
        <h2 className="flex items-center gap-2 border-b border-gray-100 px-5 py-3 text-sm font-semibold text-gray-900">
          <UserRound className="h-4 w-4 text-gray-400" /> Mis datos
        </h2>
        <dl className="grid gap-x-6 gap-y-3 px-5 py-4 text-sm sm:grid-cols-2">
          {[
            ["Nombre", p.name],
            ["Cédula", p.documentNumber],
            ["Correo", p.email],
            ["Teléfono", p.phone],
            ["Ciudad", [p.city, p.region].filter(Boolean).join(", ") || null],
          ].map(([k, v]) => (
            <div key={k as string}>
              <dt className="text-xs text-gray-500">{k}</dt>
              <dd className="text-gray-900">{v || "—"}</dd>
            </div>
          ))}
        </dl>
        <p className="border-t border-gray-100 px-5 py-3 text-xs text-gray-500">Si algún dato está mal, actualízalo en Survey o escríbenos.</p>
      </section>
    </div>
  );
}
