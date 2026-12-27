import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bell,
  Building2,
  Clock,
  Cpu,
  Database,
  FlaskConical,
  History,
  LayoutDashboard,
  Mic,
  RadioTower,
  Settings,
  Volume2,
} from 'lucide-react';
import type { NavSectionId } from '../types/seismic';
import {
  ChristmasErrorBoundary,
  ChristmasHollyAccent,
  ChristmasSnowLayer,
} from './ChristmasTheme';

interface NavigationProps {
  activeSection: NavSectionId;
  onSelect: (id: NavSectionId) => void;
  unreadNotifications: number;
  simulationActive: boolean;
  christmasActive?: boolean;
  christmasSimulateError?: boolean;
}

const NAV_ITEMS: Array<{
  id: NavSectionId;
  label: string;
  icon: typeof LayoutDashboard;
}> = [
  { id: 'operations', label: 'Operaciones', icon: LayoutDashboard },
  { id: 'institutions', label: 'Instituciones', icon: Building2 },
  { id: 'catalog', label: 'Catálogo', icon: Database },
  { id: 'stations', label: 'Estaciones', icon: RadioTower },
  { id: 'processing', label: 'Procesamiento', icon: Cpu },
  { id: 'statistics', label: 'Estadísticas', icon: BarChart3 },
  { id: 'test_mode', label: 'Modo de Prueba', icon: FlaskConical },
  { id: 'historical', label: 'Históricos', icon: History },
  { id: 'history', label: 'Actividad', icon: Clock },
  { id: 'notifications', label: 'Notificaciones', icon: Bell },
  { id: 'sounds', label: 'Sonidos', icon: Volume2 },
  { id: 'voices', label: 'Voces', icon: Mic },
  { id: 'early_warning', label: 'Alerta Temprana', icon: AlertTriangle },
  { id: 'settings', label: 'Configuración', icon: Settings },
];

export function Navigation({
  activeSection,
  onSelect,
  unreadNotifications,
  simulationActive,
  christmasActive = false,
  christmasSimulateError = false,
}: NavigationProps) {
  return (
    <nav
      aria-label="Navegación principal de QuakePa"
      className={`relative overflow-hidden border-b border-[#1e324e] bg-[#0a1424] px-2 py-1 lg:px-3 ${
        christmasActive ? 'qp-christmas-nav' : ''
      }`}
    >
      {christmasActive && (
        <ChristmasErrorBoundary simulateError={christmasSimulateError}>
          <ChristmasSnowLayer active={christmasActive} surface="navigation" />
        </ChristmasErrorBoundary>
      )}
      <div className="relative z-10 flex items-center gap-1">
        <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              className={`flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-[10.5px] font-medium whitespace-nowrap transition-colors ${
                active
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-300 hover:bg-[#13233b] hover:text-white'
              }`}
            >
              <Icon className="h-3 w-3 shrink-0" />
              <span>{item.label}</span>
              {item.id === 'notifications' && unreadNotifications > 0 && (
                <span className="ml-0.5 rounded bg-rose-600 px-1 py-0.2 text-[9.5px] font-bold text-white tabular-nums">
                  {unreadNotifications}
                </span>
              )}
              {item.id === 'test_mode' && simulationActive && (
                <Activity className="h-3 w-3 text-amber-300" />
              )}
            </button>
          );
        })}
        </div>
        {christmasActive && (
          <ChristmasErrorBoundary simulateError={christmasSimulateError}>
            <ChristmasHollyAccent active={christmasActive} className="hidden h-4 w-6 shrink-0 xl:block" />
          </ChristmasErrorBoundary>
        )}
      </div>
    </nav>
  );
}
