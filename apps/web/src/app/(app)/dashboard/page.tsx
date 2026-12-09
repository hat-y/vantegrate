import React from 'react';
import { 
  TrendingUp, 
  Users, 
  ShoppingCart, 
  Activity, 
  ArrowUpRight, 
  ArrowDownRight,
  Package,
  Clock,
  ChevronRight
} from 'lucide-react';
import Link from 'next/link';
import AreaTrendChart from '@/custom/components/charts/AreaTrendChart';
import DistributionDonutChart from '@/custom/components/charts/DistributionDonutChart';

export default function DashboardPage() {
  return (
    <div className="space-y-6 max-w-[1600px] mx-auto pb-10 animate-fade-in">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-text-main tracking-tight">Dashboard General</h1>
          <p className="text-sm text-text-muted mt-1">Resumen del rendimiento y actividad comercial de Sellium.</p>
        </div>
        <div className="flex items-center gap-3">
          <button className="text-sm font-semibold bg-surface border border-border-subtle text-text-main px-4 py-2 rounded-lg hover:bg-surface-alt transition-colors shadow-sm focus:outline-none focus:ring-2 focus:ring-primary">
            Descargar Reporte
          </button>
        </div>
      </div>

      {/* KPI Cards — brand navy for identity; semantic green/red only for deltas */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Card 1: Revenue */}
        <div className="bg-surface border border-border-subtle rounded-xl p-5 shadow-sm relative overflow-hidden group">
          <div className="flex justify-between items-start mb-4">
            <div>
              <p className="text-sm font-medium text-text-muted">Ingresos Totales</p>
              <h3 className="text-2xl font-bold text-text-main mt-1">$124,500.00</h3>
            </div>
            <div className="w-10 h-10 rounded-full bg-primary-soft flex items-center justify-center text-primary">
              <TrendingUp className="w-5 h-5" />
            </div>
          </div>
          <div className="flex items-center text-sm">
            <span className="flex items-center text-status-success font-semibold bg-status-success-soft px-2 py-0.5 rounded-full text-xs">
              <ArrowUpRight className="w-3 h-3 mr-1" />
              +14.5%
            </span>
            <span className="text-text-muted ml-2 text-xs font-medium">vs. mes anterior</span>
          </div>
          <div className="absolute -right-6 -bottom-6 w-24 h-24 bg-primary-soft rounded-full opacity-40 group-hover:scale-110 transition-transform pointer-events-none" />
        </div>

        {/* Card 2: Clientes */}
        <Link href="/sellium/customers" className="bg-surface border border-border-subtle rounded-xl p-5 shadow-sm relative overflow-hidden group hover:border-primary/50 transition-all">
          <div className="flex justify-between items-start mb-4">
            <div>
              <p className="text-sm font-medium text-text-muted">Nuevos Clientes</p>
              <h3 className="text-2xl font-bold text-text-main mt-1">1,240</h3>
            </div>
            <div className="w-10 h-10 rounded-full bg-status-info-soft flex items-center justify-center text-status-info group-hover:scale-110 transition-transform">
              <Users className="w-5 h-5" />
            </div>
          </div>
          <div className="flex items-center text-sm">
            <span className="flex items-center text-status-success font-semibold bg-status-success-soft px-2 py-0.5 rounded-full text-xs">
              <ArrowUpRight className="w-3 h-3 mr-1" />
              +8.2%
            </span>
            <span className="text-text-muted ml-2 text-xs font-medium">vs. mes anterior</span>
          </div>
          <div className="absolute -right-6 -bottom-6 w-24 h-24 bg-status-info-soft rounded-full opacity-50 group-hover:scale-110 transition-transform pointer-events-none" />
        </Link>

        {/* Card 3: Pedidos */}
        <Link href="/sellium/orders" className="bg-surface border border-border-subtle rounded-xl p-5 shadow-sm relative overflow-hidden group hover:border-primary/50 transition-all">
          <div className="flex justify-between items-start mb-4">
            <div>
              <p className="text-sm font-medium text-text-muted">Pedidos Mensuales</p>
              <h3 className="text-2xl font-bold text-text-main mt-1">854</h3>
            </div>
            <div className="w-10 h-10 rounded-full bg-primary-soft flex items-center justify-center text-primary group-hover:scale-110 transition-transform">
              <ShoppingCart className="w-5 h-5" />
            </div>
          </div>
          <div className="flex items-center text-sm">
            <span className="flex items-center text-status-danger font-semibold bg-status-danger-soft px-2 py-0.5 rounded-full text-xs">
              <ArrowDownRight className="w-3 h-3 mr-1" />
              -2.4%
            </span>
            <span className="text-text-muted ml-2 text-xs font-medium">vs. mes anterior</span>
          </div>
          <div className="absolute -right-6 -bottom-6 w-24 h-24 bg-primary-soft rounded-full opacity-40 group-hover:scale-110 transition-transform pointer-events-none" />
        </Link>

        {/* Card 4: Productos */}
        <Link href="/sellium/products" className="bg-surface border border-border-subtle rounded-xl p-5 shadow-sm relative overflow-hidden group hover:border-primary/50 transition-all">
          <div className="flex justify-between items-start mb-4">
            <div>
              <p className="text-sm font-medium text-text-muted">Catálogo Productos</p>
              <h3 className="text-2xl font-bold text-text-main mt-1">142 items</h3>
            </div>
            <div className="w-10 h-10 rounded-full bg-status-warning-soft flex items-center justify-center text-status-warning group-hover:scale-110 transition-transform">
              <Package className="w-5 h-5" />
            </div>
          </div>
          <div className="flex items-center text-sm">
            <span className="flex items-center text-status-success font-semibold bg-status-success-soft px-2 py-0.5 rounded-full text-xs">
              <ArrowUpRight className="w-3 h-3 mr-1" />
              +12 nuevos
            </span>
            <span className="text-text-muted ml-2 text-xs font-medium">este mes</span>
          </div>
          <div className="absolute -right-6 -bottom-6 w-24 h-24 bg-status-warning-soft rounded-full opacity-50 group-hover:scale-110 transition-transform pointer-events-none" />
        </Link>
      </div>

      {/* Interactive Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Main Area Trend Chart (2 Cols) */}
        <div className="lg:col-span-2">
          <AreaTrendChart />
        </div>

        {/* Donut Distribution Chart (1 Col) */}
        <div className="lg:col-span-1">
          <DistributionDonutChart />
        </div>
      </div>

      {/* Activity Feed & Recent Orders Section */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Recent Orders Mini Table (2 Cols) */}
        <div className="lg:col-span-2 bg-surface border border-border-subtle rounded-xl shadow-sm overflow-hidden flex flex-col">
          <div className="p-5 border-b border-border-subtle flex justify-between items-center bg-surface">
            <div>
              <h2 className="text-lg font-semibold text-text-main tracking-tight">Últimos Pedidos Destacados</h2>
              <p className="text-xs text-text-muted mt-0.5">Operaciones recientes en la plataforma</p>
            </div>
            <Link
              href="/sellium/orders"
              className="text-xs font-semibold text-primary hover:underline focus:outline-none focus:ring-2 focus:ring-primary rounded px-2 py-1"
            >
              Ver Todos →
            </Link>
          </div>
          <div className="overflow-x-auto flex-1">
            <table className="w-full text-left text-sm whitespace-nowrap">
              <thead className="bg-surface-alt/40 text-text-muted border-b border-border-subtle">
                <tr>
                  <th className="px-6 py-3 font-bold text-xs uppercase tracking-wider">ID del Pedido</th>
                  <th className="px-6 py-3 font-bold text-xs uppercase tracking-wider">Cliente</th>
                  <th className="px-6 py-3 font-bold text-xs uppercase tracking-wider">Fecha</th>
                  <th className="px-6 py-3 font-bold text-xs uppercase tracking-wider">Monto Total</th>
                  <th className="px-6 py-3 font-bold text-xs uppercase tracking-wider">Estado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                <tr className="hover:bg-surface-alt/60 transition-colors group">
                  <td className="px-6 py-4 font-mono text-xs text-text-muted group-hover:text-primary transition-colors">#ORD-9021</td>
                  <td className="px-6 py-4 font-semibold text-text-main">Acme Corp</td>
                  <td className="px-6 py-4 text-text-muted text-xs">29 Jul 2026</td>
                  <td className="px-6 py-4 font-semibold text-text-main">$1,240.00</td>
                  <td className="px-6 py-4">
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-bold uppercase bg-status-success-soft text-status-success border border-status-success/25">
                      Completado
                    </span>
                  </td>
                </tr>
                <tr className="hover:bg-surface-alt/60 transition-colors group">
                  <td className="px-6 py-4 font-mono text-xs text-text-muted group-hover:text-primary transition-colors">#ORD-9020</td>
                  <td className="px-6 py-4 font-semibold text-text-main">Global Tech</td>
                  <td className="px-6 py-4 text-text-muted text-xs">28 Jul 2026</td>
                  <td className="px-6 py-4 font-semibold text-text-main">$8,450.50</td>
                  <td className="px-6 py-4">
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-bold uppercase bg-status-info-soft text-status-info border border-status-info/25">
                      En Proceso
                    </span>
                  </td>
                </tr>
                <tr className="hover:bg-surface-alt/60 transition-colors group">
                  <td className="px-6 py-4 font-mono text-xs text-text-muted group-hover:text-primary transition-colors">#ORD-9019</td>
                  <td className="px-6 py-4 font-semibold text-text-main">Stark Industries</td>
                  <td className="px-6 py-4 text-text-muted text-xs">27 Jul 2026</td>
                  <td className="px-6 py-4 font-semibold text-text-main">$340.25</td>
                  <td className="px-6 py-4">
                    <span className="inline-flex items-center px-2.5 py-0.5 rounded-md text-xs font-bold uppercase bg-status-warning-soft text-status-warning border border-status-warning/30">
                      Pendiente
                    </span>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {/* Activity Feed (1 Col) */}
        <div className="bg-surface border border-border-subtle rounded-xl shadow-sm flex flex-col">
          <div className="p-5 border-b border-border-subtle bg-surface">
            <h2 className="text-lg font-semibold text-text-main tracking-tight">Actividad Reciente</h2>
          </div>
          <div className="p-5 flex-1 overflow-y-auto max-h-[365px]">
            <div className="space-y-6 relative">
              {/* Vertical line connecting items */}
              <div className="absolute top-4 bottom-4 left-4 w-px bg-border-subtle -z-10" />
              
              {/* Item 1 */}
              <div className="flex gap-4 items-start">
                <div className="w-8 h-8 rounded-full bg-surface border border-border-subtle flex items-center justify-center shrink-0 shadow-sm">
                  <Package className="w-4 h-4 text-primary" />
                </div>
                <div className="pt-1.5">
                  <p className="text-sm text-text-main leading-tight">
                    <span className="font-semibold">Pedido #4892</span> confirmado por 
                    <span className="font-semibold text-primary"> Acme Corp</span>
                  </p>
                  <div className="flex items-center gap-1 mt-1 text-xs text-text-muted font-medium">
                    <Clock className="w-3 h-3" />
                    Hace 12 minutos
                  </div>
                </div>
              </div>
              
              {/* Item 2 */}
              <div className="flex gap-4 items-start">
                <div className="w-8 h-8 rounded-full bg-surface border border-border-subtle flex items-center justify-center shrink-0 shadow-sm">
                  <TrendingUp className="w-4 h-4 text-status-success" />
                </div>
                <div className="pt-1.5">
                  <p className="text-sm text-text-main leading-tight">
                    Campaña &quot;Verano 2026&quot; alcanzó el <span className="font-semibold">50% de conversión</span>
                  </p>
                  <div className="flex items-center gap-1 mt-1 text-xs text-text-muted font-medium">
                    <Clock className="w-3 h-3" />
                    Hace 2 horas
                  </div>
                </div>
              </div>

              {/* Item 3 */}
              <div className="flex gap-4 items-start">
                <div className="w-8 h-8 rounded-full bg-surface border border-border-subtle flex items-center justify-center shrink-0 shadow-sm">
                  <Users className="w-4 h-4 text-status-info" />
                </div>
                <div className="pt-1.5">
                  <p className="text-sm text-text-main leading-tight">
                    <span className="font-semibold text-primary">Global Tech</span> se registró como nuevo cliente VIP
                  </p>
                  <div className="flex items-center gap-1 mt-1 text-xs text-text-muted font-medium">
                    <Clock className="w-3 h-3" />
                    Hace 5 horas
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div className="p-3 border-t border-border-subtle bg-surface-alt/30 text-center">
            <Link
              href="/sellium/chat-console"
              className="text-xs font-semibold text-primary hover:text-primary/80 inline-flex items-center justify-center w-full focus:outline-none focus:underline"
            >
              Ir a la consola de chats <ChevronRight className="w-3 h-3 ml-1" />
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
