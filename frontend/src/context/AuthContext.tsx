import { createContext, useContext, useState, useEffect, type ReactNode } from 'react';
import axios from 'axios';

export interface TenantFeatures {
  dashboard?: boolean;
  contactos?: boolean;
  companies?: boolean;
  projects?: boolean;
  comunicaciones?: boolean;
  encuestas?: boolean;
  cursos?: boolean;
  automatizaciones?: boolean;
  reclutamiento?: boolean;
  /** Sincroniza los clientes de una cuenta organización con Survey. */
  surveySync?: boolean;
  [key: string]: unknown;
}

interface TenantRole {
  tenantId: string;
  role: string;
  tenant: {
    id: string;
    name: string;
    slug: string;
    iconPath: string | null;
    features?: TenantFeatures | null;
    /** Cuenta organización (base central de personas y reportes de sus proyectos). */
    isOrganization?: boolean;
  };
}

interface PendingInvite {
  tenantId: string;
  role: string;
  tenant: {
    id: string;
    name: string;
    slug: string;
    iconPath: string | null;
  };
}

interface AuthUser {
  id: string;
  name: string;
  email: string;
  isSuperAdmin: boolean;
  needsPasswordSetup?: boolean;
  avatarPath?: string | null;
  apiToken?: string | null;
  tenantRoles: TenantRole[];
  pendingInvites: PendingInvite[];
}

interface AuthContextType {
  user: AuthUser | null;
  token: string | null;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<string>;
  loginWithGoogle: (credential: string) => Promise<string>;
  logout: () => void;
  acceptInvite: (tenantId: string) => Promise<void>;
  declineInvite: (tenantId: string) => void;
  refreshUser: () => Promise<void>;
  isAuthenticated: boolean;
}

const AuthContext = createContext<AuthContextType | null>(null);

const API_BASE = import.meta.env.VITE_API_URL || '/api';

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [token, setToken] = useState<string | null>(
    () => localStorage.getItem('token'),
  );
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    if (token) {
      fetchProfile();
    } else {
      setIsLoading(false);
    }
  }, []);

  async function fetchProfile() {
    try {
      const { data } = await axios.get(`${API_BASE}/auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      setUser({
        id: data.id,
        name: data.name,
        email: data.email,
        isSuperAdmin: data.isSuperAdmin,
        needsPasswordSetup: data.needsPasswordSetup,
        avatarPath: data.avatarPath ?? null,
        apiToken: data.apiToken ?? null,
        tenantRoles: data.tenantRoles?.map((tr: any) => ({
          tenantId: tr.tenantId,
          role: tr.role,
          tenant: {
            id: tr.tenant.id,
            name: tr.tenant.name,
            slug: tr.tenant.slug,
            iconPath: tr.tenant.iconPath,
            features: tr.tenant.features ?? null,
            isOrganization: !!tr.tenant.isOrganization,
          },
        })) ?? [],
        pendingInvites: data.pendingInvites?.map((tr: any) => ({
          tenantId: tr.tenantId,
          role: tr.role,
          tenant: {
            id: tr.tenant.id,
            name: tr.tenant.name,
            slug: tr.tenant.slug,
            iconPath: tr.tenant.iconPath,
          },
        })) ?? [],
      });
    } catch {
      localStorage.removeItem('token');
      setToken(null);
      setUser(null);
    } finally {
      setIsLoading(false);
    }
  }

  async function login(email: string, password: string): Promise<string> {
    const { data } = await axios.post(`${API_BASE}/auth/login`, {
      email,
      password,
    });

    localStorage.setItem('token', data.access_token);
    setToken(data.access_token);
    setUser(data.user);

    return data.redirectTo;
  }

  async function loginWithGoogle(credential: string): Promise<string> {
    const { data } = await axios.post(`${API_BASE}/auth/google`, { credential });

    localStorage.setItem('token', data.access_token);
    setToken(data.access_token);
    setUser(data.user);

    return data.redirectTo;
  }

  function logout() {
    localStorage.removeItem('token');
    setToken(null);
    setUser(null);
  }

  async function acceptInvite(tenantId: string) {
    await axios.post(`${API_BASE}/auth/accept-invite`, { tenantId }, {
      headers: { Authorization: `Bearer ${token}` },
    });
    // Move from pendingInvites to tenantRoles
    if (user) {
      const invite = user.pendingInvites.find((i) => i.tenantId === tenantId);
      if (invite) {
        setUser({
          ...user,
          tenantRoles: [...user.tenantRoles, invite],
          pendingInvites: user.pendingInvites.filter((i) => i.tenantId !== tenantId),
        });
      }
    }
  }

  async function declineInvite(tenantId: string) {
    await axios.post(`${API_BASE}/auth/decline-invite`, { tenantId }, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (user) {
      setUser({
        ...user,
        pendingInvites: user.pendingInvites.filter((i) => i.tenantId !== tenantId),
      });
    }
  }

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        isLoading,
        login,
        loginWithGoogle,
        logout,
        acceptInvite,
        declineInvite,
        refreshUser: fetchProfile,
        isAuthenticated: !!user,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return context;
}
