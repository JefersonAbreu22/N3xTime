import { Link } from 'react-router-dom';

export default function DashboardHeader({
  currentPageTitle,
  profileLabel,
  user,
  companySlug,
  displayInitials,
  onLogin,
  companies,
  currentCompanyId,
  onCompanyChange,
}: {
  currentPageTitle: string;
  profileLabel: string;
  user?: { name: string; role: string } | null;
  companySlug?: string;
  displayInitials: string;
  onLogin: () => void;
  companies?: Array<{ companyId: number; name: string }>;
  currentCompanyId?: number;
  onCompanyChange?: (companyId: number) => void;
}) {
  return (
    <header className="shrink-0 border-b border-[#e2e5e7] bg-white px-4 py-3 md:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[11px] font-medium text-[#6b7280]">
            {profileLabel}
          </div>
          <h1 className="mt-0.5 text-lg font-semibold tracking-tight text-[#20262d]">
            {currentPageTitle}
          </h1>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-3">
          {companies && companies.length > 1 && onCompanyChange && (
            <select className="field-input h-11 min-w-[190px] py-2" value={currentCompanyId} onChange={(event) => onCompanyChange(Number(event.target.value))}>
              {companies.map((company) => <option key={company.companyId} value={company.companyId}>{company.name}</option>)}
            </select>
          )}
          {user ? (
            <>
              {user.role === 'admin' && companySlug && (
                <Link to={`/${companySlug}/kiosk`} className="btn-secondary hidden sm:inline-flex">
                  Abrir Totem
                </Link>
              )}
              <div className="flex min-w-0 items-center gap-2.5">
                <div title={user.name} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#d7e2e1] bg-[#edf4f3] text-xs font-semibold text-[#026666]">
                  {displayInitials}
                </div>
                <div className="hidden text-xs leading-tight sm:block">
                  <p className="max-w-48 truncate font-medium text-[#20262d]">{user.name}</p>
                  <p className="mt-1 text-[11px] text-[#6b7280]">{profileLabel}</p>
                </div>
              </div>
            </>
          ) : (
            <button onClick={onLogin} className="btn-primary">
              Entrar
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
