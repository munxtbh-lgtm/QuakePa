import {
  Activity,
  BarChart3,
  Bell,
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

interface NavigationProps {
  activeSection: NavSectionId;
  onSelect: (id: NavSectionId) => void;
  unreadNotifications: number;
  simulationActive: boolean;
}

const NAV_ITEMS: Array<{
  id: NavSectionId;
  label: string;
  icon: typeof LayoutDashboard;
}> = [
  { id: 'operations', label: 'Centro de Operaciones', icon: LayoutDashboard },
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
  { id: 'settings', label: 'Configuración', icon: Settings },
];

export function Navigation({
  activeSection,
  onSelect,
  unreadNotifications,
  simulationActive,
}: NavigationProps) {
  return (
    <nav
      aria-label="Navegación principal de QuakePa"
      className="border-b border-[#1e324e] bg-[#0a1424] px-2 py-1 lg:px-3"
    >
      <div className="flex items-center gap-0.5 overflow-x-auto">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelect(item.id)}
              className={`flex shrink-0 items-center gap-1 rounded px-2 py-1 text-[11px] font-medium whitespace-nowrap transition-colors ${
                active
                  ? 'bg-sky-600 text-white'
                  : 'text-slate-300 hover:bg-[#13233b] hover:text-white'
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span>{item.label}</span>
              {item.id === 'notifications' && unreadNotifications > 0 && (
                <span className="ml-0.5 rounded bg-rose-600 px-1.5 py-0.2 text-[10px] font-bold text-white tabular-nums">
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
    </nav>
  );
}
