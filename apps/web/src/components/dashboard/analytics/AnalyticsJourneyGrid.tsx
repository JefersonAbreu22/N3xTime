import { formatMinutes } from '../dashboardUtils';
import { analyzeRows, compactDate, dayStyles, signedMinutes, type DayTone } from './analyticsModel';

type Person = ReturnType<typeof analyzeRows>[number];

export default function AnalyticsJourneyGrid({ people, dates, today, onSelect }: {
  people: Person[];
  dates: string[];
  today: string;
  onSelect: (userId: number, date?: string) => void;
}) {
  const months = new Map<string, string[]>();
  for (const date of dates) {
    const month = date.slice(0, 7);
    months.set(month, [...(months.get(month) ?? []), date]);
  }

  return <section className="an-journeys" aria-label="Jornadas dos colaboradores">
    <div className="an-journey-heading"><div><h2>Jornadas da equipe</h2><p>Cada quadrado representa um dia. Selecione para conferir os detalhes.</p></div><span>{people.length} {people.length === 1 ? 'colaborador' : 'colaboradores'} · {dates.length} dias</span></div>

    <div className="an-journey-legend" aria-label="Legenda das situações da jornada">
      {(Object.keys(dayStyles) as DayTone[]).map(tone => <span key={tone}><i className="an-journey-swatch" aria-hidden="true" style={{ backgroundColor: dayStyles[tone].color }} />{dayStyles[tone].label}</span>)}
      <span><i className="an-journey-pending-key" aria-hidden="true" />Solicitação pendente</span>
    </div>

    {[...months].map(([month, monthDates]) => {
      const label = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' }).format(new Date(`${month}-01T12:00:00`));
      return <section className="an-journey-month" key={month} aria-label={label}>
        <h3>{label}</h3>
        <div className="an-journey-row an-journey-date-row" aria-hidden="true">
          <span>Colaborador / setor</span>
          <div className="an-journey-cells" style={{ gridTemplateColumns: `repeat(${monthDates.length}, minmax(0, 1fr))` }}>{monthDates.map(date => <span key={date} className={`an-journey-date ${date === today ? 'is-today' : ''} ${[0, 6].includes(new Date(`${date}T12:00:00`).getDay()) ? 'is-weekend' : ''}`}><small>{new Date(`${date}T12:00:00`).toLocaleDateString('pt-BR', { weekday: 'narrow' })}</small><b>{date.slice(8)}</b></span>)}</div>
          <span className="an-journey-balance-heading">Saldo do período</span>
        </div>

        {people.map(person => {
          const byDate = new Map(person.days.map(item => [item.day.date, item]));
          return <div className="an-journey-row" key={person.row.userId}>
            <button type="button" className="an-journey-person" title={`${person.row.name} · ${person.row.departmentName || 'Sem setor'}`} onClick={() => onSelect(person.row.userId)}><strong>{person.row.name}</strong><small>{person.row.departmentName || 'Sem setor'}</small></button>
            <div className="an-journey-cells" style={{ gridTemplateColumns: `repeat(${monthDates.length}, minmax(0, 1fr))` }}>{monthDates.map(date => {
              const item = byDate.get(date);
              const description = `${person.row.name}, ${compactDate(date)}: ${item?.label ?? 'Sem dados nesta data'}${item?.pending ? ' · Solicitação pendente' : ''}`;
              return <span className="an-journey-slot" key={date}>
                <small aria-hidden="true">{date.slice(8)}</small>
                {item ? <button type="button" className={`an-journey-cell ${date === today ? 'is-today' : ''}`} style={{ backgroundColor: dayStyles[item.tone].color }} aria-label={description} title={`${description}\nTrabalhado: ${formatMinutes(item.day.workedMinutes)} · Saldo: ${signedMinutes(item.day.balanceMinutes)}`} onClick={() => onSelect(person.row.userId, date)}>{item.pending > 0 && <span className="an-journey-pending-dot" />}</button> : <span className="an-journey-cell is-empty" role="img" aria-label={description} title={description} />}
              </span>;
            })}</div>
            <strong className={`an-journey-balance ${person.row.bankHours.balanceMinutesTotal < 0 ? 'an-text-red' : 'an-text-teal'}`} title="Saldo de todo o período selecionado"><small>Saldo do período</small>{signedMinutes(person.row.bankHours.balanceMinutesTotal)}</strong>
          </div>;
        })}
      </section>;
    })}
    <p className="an-journey-note">Dias em andamento não são classificados como falta. Solicitações pendentes não abonam a jornada. O saldo à direita considera todo o período selecionado.</p>
  </section>;
}
