import React from 'react';

export default function AccountsPage() {
  return (
    <div className="p-6 space-y-6 max-w-5xl mx-auto text-slate-100 min-h-[70vh] flex flex-col justify-between">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between space-y-4 sm:space-y-0">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight bg-clip-text text-transparent bg-gradient-to-r from-white via-slate-100 to-indigo-300">
            Cuentas
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Administración y vinculación de cuentas de clientes.
          </p>
        </div>
      </div>

      {/* Clean Placeholder Panel */}
      <div className="flex-1 bg-slate-900/50 backdrop-blur-md border border-slate-800 rounded-3xl p-8 flex flex-col items-center justify-center text-center space-y-4 shadow-xl shadow-slate-950/40 min-h-[300px]">
        <div className="w-16 h-16 rounded-2xl bg-slate-800 border border-slate-700 flex items-center justify-center text-indigo-400">
          <svg className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
          </svg>
        </div>
        <div className="space-y-2">
          <h2 className="text-xl font-bold text-white">Sin cuentas vinculadas</h2>
          <p className="text-slate-400 text-sm max-w-md mx-auto leading-relaxed">
            Aquí se listarán las cuentas asignadas a tu agente de ventas Sellium una vez que se conecten los orígenes de datos.
          </p>
        </div>
        <button className="mt-2 px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-sm font-semibold transition-all duration-200 shadow-md shadow-indigo-500/10 hover:shadow-indigo-500/20">
          + Conectar Cuenta
        </button>
      </div>

      {/* Footer Info */}
      <div className="pt-6 border-t border-slate-800/80 text-xs text-slate-500 text-center sm:text-left">
        Sellium Core Integration • Accounts Module
      </div>
    </div>
  );
}
