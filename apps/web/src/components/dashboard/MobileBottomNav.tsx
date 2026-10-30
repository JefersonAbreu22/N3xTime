import { Link } from 'react-router-dom';
import type { DashboardMobileNavItem } from './dashboardNavigation';

export default function MobileBottomNav({
  items,
  pathname,
}: {
  items: DashboardMobileNavItem[];
  pathname: string;
}) {
  return (
    <nav aria-label="Navegação principal" className="shrink-0 border-t border-[#d9d7d7] bg-white px-2 pb-[calc(env(safe-area-inset-bottom)+0.5rem)] pt-2 lg:hidden">
      <div className="grid gap-1" style={{ gridTemplateColumns: `repeat(${Math.max(items.length, 1)}, minmax(0, 1fr))` }}>
        {items.map((item) => {
          const Icon = item.icon;
          const isActive = pathname === item.path || item.path !== '/dashboard' && pathname.startsWith(`${item.path}/`);

          return (
            <Link
              key={item.path}
              to={item.path}
              aria-current={isActive ? 'page' : undefined}
              className={`flex min-w-0 flex-col items-center justify-center rounded-lg px-1 py-2 text-center transition ${
                isActive ? 'bg-[#edf8f8] text-[#026666]' : 'text-[#6e6a6a] hover:bg-[#f4f8f8] hover:text-[#191717]'
              }`}
            >
              <Icon className={`h-5 w-5 ${isActive ? 'text-[#026666]' : 'text-[#7d7777]'}`} />
              <span className="mt-1 text-[11px] font-medium">{item.shortName}</span>
            </Link>
          );
        })}
      </div>
    </nav>
  );
}
