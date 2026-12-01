import { useNextRace } from "../../home/useNextRace";
import { getRaceResults } from "../../../data/championship/results";
import { useLiveSeasonData } from "../../../hooks/useLiveSeasonData";
import { useReducedMotion } from "../../../hooks/useReducedMotion";
import { useNavigationStore } from "../../../store/useNavigationStore";
import { prefetchStormRoute } from "../routePrefetch";
import { useStormShell } from "../stormShellContext";
import { StormOverview } from "../StormOverview";

export function StormHomeRoute() {
  const lang = useNavigationStore((s) => s.lang);
  const reducedMotion = useReducedMotion();
  const nextRace = useNextRace();
  const { openInspection } = useStormShell();
  const { standings, latestResult } = useLiveSeasonData(2026);
  const fallbackLatest = getRaceResults(2026).slice(-1)[0];

  return (
    <StormOverview
      lang={lang}
      season={2026}
      reducedMotion={reducedMotion}
      nextRace={nextRace}
      latestResult={latestResult ?? fallbackLatest}
      standings={standings}
      onInspect={openInspection}
      onPrefetchRoute={(target) => {
        prefetchStormRoute(target);
      }}
    />
  );
}

export default StormHomeRoute;
