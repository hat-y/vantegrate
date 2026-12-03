'use client';

import React, { useCallback, useEffect, useState } from 'react';

interface User {
  ID: number;
  USERNAME: string;
  PROFILE: 'admin' | 'user';
  IS_ACTIVE: number;
  CREATED_AT: string;
}

interface UsersApiResponse {
  users?: User[];
  error?: string;
}

function getErrorMessage(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

export default function UsersPage() {
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Form states
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [profile, setProfile] = useState<'admin' | 'user'>('user');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);

  // Initial mount fetch. The setState calls all happen AFTER the first
  // `await`, so the synchronous portion of this effect body never calls
  // setState — which satisfies the react-hooks/set-state-in-effect rule.
  // The `loading` state is already `true` from its initial useState value,
  // so we don't need to set it on mount.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/users');
        if (cancelled) return;
        if (!res.ok) {
          if (res.status === 403) {
            throw new Error('No tienes permisos para ver esta página.');
          }
          throw new Error('Error al cargar la lista de usuarios');
        }
        const data: UsersApiResponse = await res.json();
        if (cancelled) return;
        setError(null);
        setUsers(data.users ?? []);
      } catch (err) {
        if (cancelled) return;
        setError(getErrorMessage(err, 'Error de conexión'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Refresh helper used by event handlers (e.g. after creating a user).
  // NOT called from a useEffect, so synchronous setState is fine here.
  const refreshUsers = useCallback(async (): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/users');
      if (!res.ok) {
        if (res.status === 403) {
          throw new Error('No tienes permisos para ver esta página.');
        }
        throw new Error('Error al cargar la lista de usuarios');
      }
      const data: UsersApiResponse = await res.json();
      setUsers(data.users ?? []);
    } catch (err) {
      setError(getErrorMessage(err, 'Error de conexión'));
    } finally {
      setLoading(false);
    }
  }, []);

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password.trim()) {
      setError('Por favor, completa todos los campos.');
      return;
    }

    setIsSubmitting(true);
    setLoading(true);
    setError(null);
    setSuccess(null);

    try {
      const res = await fetch('/api/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password, profile }),
      });

      const data: UsersApiResponse = await res.json();

      if (!res.ok) {
        throw new Error(data.error || 'Error al crear el usuario');
      }

      setSuccess(`Usuario '${username}' creado con éxito.`);
      setUsername('');
      setPassword('');
      setProfile('user');
      setShowAddForm(false);
      void refreshUsers(); // Refresh list
    } catch (err) {
      setError(getErrorMessage(err, 'Error de conexión'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="p-6 space-y-6 max-w-5xl mx-auto text-slate-100">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between space-y-4 sm:space-y-0">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight bg-clip-text text-transparent bg-gradient-to-r from-white via-slate-100 to-indigo-300">
            Gestión de Usuarios
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Administra las credenciales, perfiles y accesos de los usuarios del sistema.
          </p>
        </div>
        <div>
          <button
            onClick={() => {
              setShowAddForm(!showAddForm);
              setError(null);
              setSuccess(null);
            }}
            className="px-4 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-semibold transition-all duration-200 shadow-md shadow-indigo-500/10 hover:shadow-indigo-500/20"
          >
            {showAddForm ? 'Cancelar' : '+ Nuevo Usuario'}
          </button>
        </div>
      </div>

      {/* Alert Messages */}
      {error && (
        <div className="p-4 bg-red-950/20 border border-red-900/50 text-red-400 rounded-xl text-sm">
          {error}
        </div>
      )}
      {success && (
        <div className="p-4 bg-emerald-950/20 border border-emerald-900/50 text-emerald-400 rounded-xl text-sm">
          {success}
        </div>
      )}

      {/* Create User Form Section */}
      {showAddForm && (
        <div className="p-6 bg-slate-900/40 backdrop-blur-md border border-slate-800 rounded-2xl shadow-xl space-y-4">
          <h2 className="text-lg font-bold text-white">Crear Nuevo Usuario</h2>
          <form onSubmit={handleCreateUser} className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
            <div>
              <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
                Usuario (Username)
              </label>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="ej. juan.perez"
                className="w-full px-4 py-2.5 bg-slate-950 border border-slate-800 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 text-slate-100 placeholder-slate-700 transition-all"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
                Contraseña
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full px-4 py-2.5 bg-slate-950 border border-slate-800 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 text-slate-100 placeholder-slate-700 transition-all"
                required
              />
            </div>
            <div className="flex gap-4">
              <div className="flex-1">
                <label className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">
                  Perfil (Rol)
                </label>
                <select
                  value={profile}
                  onChange={(e) => setProfile(e.target.value as 'admin' | 'user')}
                  className="w-full px-4 py-2.5 bg-slate-950 border border-slate-800 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500 text-slate-100 transition-all"
                >
                  <option value="user">Usuario</option>
                  <option value="admin">Administrador</option>
                </select>
              </div>
              <button
                type="submit"
                disabled={isSubmitting}
                className="px-6 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-800/50 text-white rounded-xl text-sm font-semibold transition-all duration-200 h-[42px] flex items-center justify-center shadow-md shadow-indigo-500/10"
              >
                {isSubmitting ? 'Guardando...' : 'Guardar'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Users List Table */}
      <div className="bg-slate-900/30 border border-slate-800 rounded-2xl shadow-xl overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-sm text-slate-400">Cargando usuarios...</div>
        ) : users.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">No hay usuarios registrados o no tienes acceso.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-800">
              <thead className="bg-slate-900/50">
                <tr>
                  <th className="px-6 py-3.5 text-left text-xs font-semibold text-slate-400 uppercase tracking-wider">
                    Usuario
                  </th>
                  <th className="px-6 py-3.5 text-left text-xs font-semibold text-slate-400 uppercase tracking-wider">
                    Perfil
                  </th>
                  <th className="px-6 py-3.5 text-left text-xs font-semibold text-slate-400 uppercase tracking-wider">
                    Estado
                  </th>
                  <th className="px-6 py-3.5 text-left text-xs font-semibold text-slate-400 uppercase tracking-wider">
                    Fecha de Creación
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {users.map((user) => (
                  <tr key={user.ID} className="hover:bg-slate-900/20 transition-colors">
                    <td className="px-6 py-4 whitespace-nowrap text-sm font-bold text-white">
                      {user.USERNAME}
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm">
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                          user.PROFILE === 'admin'
                            ? 'bg-indigo-950 text-indigo-300 border border-indigo-900/50'
                            : 'bg-slate-850 text-slate-300 border border-slate-800/80'
                        }`}
                      >
                        {user.PROFILE}
                      </span>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm">
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${
                          user.IS_ACTIVE === 1
                            ? 'bg-emerald-950/60 text-emerald-400 border border-emerald-900/30'
                            : 'bg-red-950/60 text-red-400 border border-red-900/30'
                        }`}
                      >
                        {user.IS_ACTIVE === 1 ? 'Activo' : 'Inactivo'}
                      </span>
                    </td>
                    <td className="px-6 py-4 whitespace-nowrap text-sm text-slate-450">
                      {new Date(user.CREATED_AT).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
