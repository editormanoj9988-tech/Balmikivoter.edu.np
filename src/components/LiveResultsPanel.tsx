import { useMemo, useState } from 'react';
import { BarChart3, RefreshCw, Trophy } from 'lucide-react';
import { FACULTIES, type Faculty, type PublicResultsSnapshot } from '../types';

interface LiveResultsPanelProps {
  results: PublicResultsSnapshot | null;
  loading: boolean;
  onRefresh: () => void;
  defaultFaculty?: Faculty;
}

export function LiveResultsPanel({
  results,
  loading,
  onRefresh,
  defaultFaculty,
}: LiveResultsPanelProps) {
  const [facultyFilter, setFacultyFilter] = useState<'ALL' | Faculty>(
    defaultFaculty || 'ALL'
  );

  const filteredRaces = useMemo(() => {
    if (!results) return [];
    if (facultyFilter === 'ALL') return results.races;
    return results.races.filter((r) => r.faculty === facultyFilter);
  }, [results, facultyFilter]);

  const statusLabel =
    results?.election.status === 'open'
      ? 'Voting open'
      : results?.election.status === 'closed'
      ? 'Voting closed'
      : 'Scheduled';

  const statusTone =
    results?.election.status === 'open'
      ? 'bg-[#E9F7EF] text-[#166534] border-[#5BD68F]/60'
      : 'bg-[#FAF7F2] text-[#5C463B] border-[#E7DDD2]';

  return (
    <section className="blc-card p-6 sm:p-7 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-xl font-bold text-[#2B1810] flex items-center gap-2">
              <BarChart3 className="w-5 h-5 text-[#9A422D]" />
              Live poll results
            </h2>
            {results && (
              <span
                className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border ${statusTone}`}
              >
                {statusLabel}
              </span>
            )}
          </div>
          <p className="text-xs text-[#5C463B]">
            Updates automatically as verified votes are sealed. Individual ballots stay strictly private.
          </p>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="blc-btn-outline px-3.5 py-2 text-xs inline-flex items-center gap-1.5 disabled:opacity-60"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {/* Aggregate turnout summary */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <div className="rounded-xl bg-[#FAF7F2] border border-[#EFE7DF] p-4">
          <p className="text-xs text-[#6B5A50]">Ballots cast</p>
          <p className="text-2xl font-bold text-[#2B1810] tabular-nums mt-1">
            {results ? results.totalBallotsCast : '—'}
          </p>
        </div>
        <div className="rounded-xl bg-[#FAF7F2] border border-[#EFE7DF] p-4">
          <p className="text-xs text-[#6B5A50]">Voters participated</p>
          <p className="text-2xl font-bold text-[#2B1810] tabular-nums mt-1">
            {results
              ? `${results.uniqueVotersVoted} / ${results.totalRegisteredVoters}`
              : '—'}
          </p>
        </div>
        <div className="rounded-xl bg-[#FAF7F2] border border-[#EFE7DF] p-4 col-span-2 sm:col-span-1">
          <p className="text-xs text-[#6B5A50]">Overall turnout</p>
          <p className="text-2xl font-bold text-[#9A422D] tabular-nums mt-1">
            {results ? `${results.turnoutPercent.toFixed(1)}%` : '—'}
          </p>
        </div>
      </div>

      {/* Faculty filter */}
      <div className="flex flex-wrap items-center gap-2">
        {(['ALL', ...FACULTIES] as const).map((fac) => {
          const active = facultyFilter === fac;
          return (
            <button
              key={fac}
              type="button"
              onClick={() => setFacultyFilter(fac)}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors border ${
                active
                  ? 'bg-[#3A1F14] text-white border-[#3A1F14]'
                  : 'bg-white text-[#4D3B32] border-[#E7DDD2] hover:border-[#C49335]'
              }`}
            >
              {fac === 'ALL' ? 'All faculties' : fac}
            </button>
          );
        })}
      </div>

      {/* Per-race results */}
      {!results && loading ? (
        <div className="py-10 text-center text-sm text-[#6B5A50]">
          Loading live poll results…
        </div>
      ) : filteredRaces.length === 0 ? (
        <div className="rounded-xl bg-[#FAF7F2] border border-[#EFE7DF] p-8 text-center text-sm text-[#5C463B]">
          No candidates registered for this faculty yet.
        </div>
      ) : (
        <div className="grid md:grid-cols-2 gap-4">
          {filteredRaces.map((race) => {
            const topVotes = race.candidates[0]?.votes ?? 0;
            return (
              <div
                key={race.raceKey}
                className="rounded-xl bg-[#FAF7F2] border border-[#E7DDD2] p-5 space-y-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-[#2B1810]">{race.title}</h3>
                    <p className="text-xs text-[#6B5A50] mt-0.5 tabular-nums">
                      {race.totalVotes} {race.totalVotes === 1 ? 'vote' : 'votes'} counted
                    </p>
                  </div>
                </div>

                <div className="space-y-3">
                  {race.candidates.map((cand, idx) => {
                    const isLeader = topVotes > 0 && cand.votes === topVotes;
                    const barWidth = Math.max(0, Math.min(100, cand.percentage));
                    return (
                      <div key={`${race.raceKey}-${cand.name}-${idx}`} className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-sm">
                          <div className="min-w-0 flex items-center gap-1.5">
                            {isLeader && (
                              <Trophy className="w-3.5 h-3.5 text-[#C49335] shrink-0" />
                            )}
                            <span
                              className={`truncate ${
                                isLeader
                                  ? 'font-semibold text-[#2B1810]'
                                  : 'font-medium text-[#4D3B32]'
                              }`}
                            >
                              {cand.name}
                            </span>
                            {cand.party && (
                              <span className="text-[11px] text-[#7A655A] truncate">
                                · {cand.party}
                              </span>
                            )}
                          </div>
                          <span className="text-xs font-semibold tabular-nums text-[#2B1810] shrink-0">
                            {cand.votes} ({cand.percentage.toFixed(1)}%)
                          </span>
                        </div>
                        <svg
                          viewBox="0 0 100 4"
                          preserveAspectRatio="none"
                          aria-hidden="true"
                          className="w-full h-2 rounded-full overflow-hidden block"
                        >
                          <rect x="0" y="0" width="100" height="4" rx="2" fill="#E7DDD2" />
                          <rect
                            x="0"
                            y="0"
                            width={barWidth}
                            height="4"
                            rx="2"
                            fill={isLeader ? '#9A422D' : '#C49335'}
                          />
                        </svg>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
