import { useCallback, useEffect, useState } from "react";
import type {
  EngineStatus,
  EntityTarget,
  ManifestData,
  NavTab,
  NoticeItem,
  RankingsData,
  RecordRow,
  SchoolTuple,
  SearchFilters,
  SubjectId,
} from "./types/data";
import { columnarEngine } from "./lib/columnarEngine";
import { sqlEngine } from "./lib/sqlEngine";
import {
  DEFAULT_FILTERS,
  filtersToSearchParams,
  searchParamsToFilters,
} from "./lib/queryBuilder";
import { Layout } from "./components/Layout";
import { ProvenanceDrawer } from "./components/ProvenanceDrawer";
import { EntityGraphModal, type GraphTarget } from "./components/EntityGraphModal";
import { SearchPage } from "./pages/SearchPage";
import { RankingsPage } from "./pages/RankingsPage";
import { NoticesPage } from "./pages/NoticesPage";
import { SqlWorkbenchPage } from "./pages/SqlWorkbenchPage";
import { StatsPage } from "./pages/StatsPage";
import { SchoolEntityPage } from "./pages/SchoolEntityPage";
import { PersonEntityPage } from "./pages/PersonEntityPage";

function getInitialTab(): NavTab {
  const t = new URLSearchParams(window.location.search).get("tab");
  if (t === "rankings" || t === "notices" || t === "sql" || t === "stats") return t;
  return "search";
}

function getInitialEntity(): EntityTarget | null {
  const p = new URLSearchParams(window.location.search);
  const type = p.get("entity");
  const id = p.get("id") || undefined;
  if (type === "school") {
    const school = p.get("eSchool") || "";
    if (school || id) {
      return {
        type: "school",
        schoolUid: id,
        school,
        region: p.get("eRegion") || undefined,
      };
    }
  } else if (type === "person") {
    const name = p.get("eName") || "";
    if (name || id) {
      return {
        type: "person",
        personUid: id,
        name,
        focusSchool: p.get("eSchool") || undefined,
        focusRegion: p.get("eRegion") || undefined,
      };
    }
  }
  return null;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>(getInitialTab);
  const [entityTarget, setEntityTarget] = useState<EntityTarget | null>(getInitialEntity);
  const [dark, setDark] = useState<boolean>(() => {
    const saved = localStorage.getItem("olympiad-theme");
    if (saved === "dark") return true;
    if (saved === "light") return false;
    return false;
  });

  const [manifest, setManifest] = useState<ManifestData | null>(null);
  const [notices, setNotices] = useState<NoticeItem[]>([]);
  const [schools, setSchools] = useState<SchoolTuple[]>([]);
  const [rankings, setRankings] = useState<RankingsData | null>(null);
  const [engineStatus, setEngineStatus] = useState<EngineStatus>(columnarEngine.getStatus());
  const [bootNonce, setBootNonce] = useState<number>(0);

  const [filters, setFilters] = useState<SearchFilters>(() =>
    searchParamsToFilters(new URLSearchParams(window.location.search))
  );
  const [sqlText, setSqlText] = useState<string>("");
  const [selectedRecord, setSelectedRecord] = useState<RecordRow | null>(null);
  const [graphTarget, setGraphTarget] = useState<GraphTarget | null>(null);

  // Sync dark mode class
  useEffect(() => {
    const root = document.documentElement;
    if (dark) {
      root.classList.add("dark");
      localStorage.setItem("olympiad-theme", "dark");
    } else {
      root.classList.remove("dark");
      localStorage.setItem("olympiad-theme", "light");
    }
  }, [dark]);

  // Subscribe to columnar engine status
  useEffect(() => columnarEngine.subscribe(setEngineStatus), []);

  // Load static metadata first, then boot zero-WASM columnar engine
  useEffect(() => {
    let cancelled = false;
    async function boot() {
      const base = import.meta.env.BASE_URL;
      const manifestUrl = `${base}data/meta/manifest.json`;
      columnarEngine.beginManifestLoad(manifestUrl);

      let m: ManifestData;
      try {
        const mResp = await fetch(manifestUrl);
        if (!mResp.ok) throw new Error(`manifest.json HTTP ${mResp.status}`);
        m = await mResp.json();
      } catch (err) {
        if (!cancelled) {
          columnarEngine.markManifestError(err);
        }
        throw err;
      }

      if (cancelled) return;
      setManifest(m);
      columnarEngine.markManifestLoaded(m);

      // Load ultra-compact columnar binary partitions in parallel with schools autocomplete
      columnarEngine.init(m).catch(() => {});

      const sResp = await fetch(
        `${base}data/meta/schools.json?v=${encodeURIComponent(m.version)}`
      );
      if (!cancelled && sResp.ok) setSchools(await sResp.json());
    }
    boot().catch((err) => {
      console.error("Failed to load metadata:", err);
    });
    return () => {
      cancelled = true;
    };
  }, [bootNonce]);

  // Lazy-load notices.json & rankings.json when needed (rankings also useful on entity pages)
  useEffect(() => {
    if (!manifest) return;
    let cancelled = false;
    const base = import.meta.env.BASE_URL;
    if (activeTab === "notices" && notices.length === 0) {
      fetch(`${base}data/meta/notices.json?v=${encodeURIComponent(manifest.version)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!cancelled && data) setNotices(data);
        })
        .catch(() => {});
    }
    if ((activeTab === "rankings" || entityTarget !== null) && !rankings) {
      fetch(`${base}data/meta/rankings.json?v=${encodeURIComponent(manifest.version)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!cancelled && data) setRankings(data);
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [activeTab, entityTarget, manifest, notices.length, rankings]);

  const handleRetryBoot = useCallback(() => {
    sqlEngine.reset();
    columnarEngine.reset().finally(() => {
      setBootNonce((n) => n + 1);
    });
  }, []);

  // Sync filters, tab & entity page to URL query string
  useEffect(() => {
    let params: URLSearchParams;
    if (entityTarget) {
      params = new URLSearchParams();
      params.set("entity", entityTarget.type);
      if (entityTarget.type === "school") {
        if (entityTarget.schoolUid) params.set("id", entityTarget.schoolUid);
        if (entityTarget.school) params.set("eSchool", entityTarget.school);
        if (entityTarget.region) params.set("eRegion", entityTarget.region);
      } else {
        if (entityTarget.personUid) params.set("id", entityTarget.personUid);
        if (entityTarget.name) params.set("eName", entityTarget.name);
        if (entityTarget.focusSchool) params.set("eSchool", entityTarget.focusSchool);
        if (entityTarget.focusRegion) params.set("eRegion", entityTarget.focusRegion);
      }
      if (activeTab !== "search") params.set("tab", activeTab);
    } else {
      params = activeTab === "search" ? filtersToSearchParams(filters) : new URLSearchParams();
      if (activeTab !== "search") params.set("tab", activeTab);
    }
    const qs = params.toString();
    const nextUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    window.history.replaceState(null, "", nextUrl);
  }, [activeTab, entityTarget, filters]);

  const handleTabChange = useCallback((tab: NavTab) => {
    setEntityTarget(null);
    setActiveTab(tab);
  }, []);

  const handleOpenEntity = useCallback((target: EntityTarget) => {
    setEntityTarget(target);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  const handleOpenSql = useCallback((generatedSql: string) => {
    setEntityTarget(null);
    setSqlText(generatedSql);
    setActiveTab("sql");
  }, []);

  const handleFilterByPerson = useCallback((name: string) => {
    setEntityTarget(null);
    setFilters({ ...DEFAULT_FILTERS, name, nameMode: "exact" });
    setActiveTab("search");
  }, []);

  const handleFilterBySchool = useCallback((school: string) => {
    setEntityTarget(null);
    setFilters({ ...DEFAULT_FILTERS, school, schoolExact: true });
    setActiveTab("search");
  }, []);

  const handleSearchSchools = useCallback((schoolNames: string[]) => {
    setEntityTarget(null);
    if (schoolNames.length === 1) {
      setFilters({ ...DEFAULT_FILTERS, school: schoolNames[0], schoolExact: true });
    } else {
      setFilters({ ...DEFAULT_FILTERS, schools: schoolNames });
    }
    setActiveTab("search");
  }, []);

  const handleSearchPersonFromGraph = useCallback((name: string, schoolNames?: string[]) => {
    setEntityTarget(null);
    setFilters({
      ...DEFAULT_FILTERS,
      name,
      nameMode: "exact",
      schools: schoolNames && schoolNames.length > 0 ? schoolNames : [],
    });
    setActiveTab("search");
  }, []);

  const handleJumpRegion = useCallback((region: string) => {
    setEntityTarget(null);
    setFilters({ ...DEFAULT_FILTERS, regions: [region] });
    setActiveTab("search");
  }, []);

  const handleJumpSubjectYear = useCallback((subject: SubjectId | null, year: number) => {
    setEntityTarget(null);
    setFilters({
      ...DEFAULT_FILTERS,
      subjects: subject ? [subject] : [],
      yearMin: String(year),
      yearMax: String(year),
    });
    setActiveTab("search");
  }, []);

  return (
    <Layout
      activeTab={activeTab}
      onTabChange={handleTabChange}
      engineStatus={engineStatus}
      onRetryBoot={handleRetryBoot}
      manifest={manifest}
      dark={dark}
      onToggleDark={() => setDark((d) => !d)}
    >
      {entityTarget?.type === "school" ? (
        <SchoolEntityPage
          schoolUid={entityTarget.schoolUid}
          school={entityTarget.school}
          region={entityTarget.region}
          schools={schools}
          rankings={rankings}
          engineStatus={engineStatus}
          onRetryBoot={handleRetryBoot}
          onBack={() => setEntityTarget(null)}
          onOpenEntity={handleOpenEntity}
          onOpenGraph={setGraphTarget}
          onSearchSchools={handleSearchSchools}
          onSelectRecord={setSelectedRecord}
        />
      ) : entityTarget?.type === "person" ? (
        <PersonEntityPage
          personUid={entityTarget.personUid}
          name={entityTarget.name}
          focusSchool={entityTarget.focusSchool}
          focusRegion={entityTarget.focusRegion}
          rankings={rankings}
          engineStatus={engineStatus}
          onRetryBoot={handleRetryBoot}
          onBack={() => setEntityTarget(null)}
          onOpenEntity={handleOpenEntity}
          onOpenGraph={setGraphTarget}
          onSearchPerson={handleSearchPersonFromGraph}
          onSelectRecord={setSelectedRecord}
        />
      ) : (
        <>
          {activeTab === "search" && (
            <SearchPage
              manifest={manifest}
              schools={schools}
              engineStatus={engineStatus}
              onRetryBoot={handleRetryBoot}
              filters={filters}
              onFiltersChange={setFilters}
              onOpenSql={handleOpenSql}
              onSelectRecord={setSelectedRecord}
              onOpenGraph={setGraphTarget}
              onOpenEntity={handleOpenEntity}
            />
          )}

          {activeTab === "rankings" && (
            <RankingsPage
              rankings={rankings}
              engineStatus={engineStatus}
              onJumpSchool={handleFilterBySchool}
              onJumpPerson={handleSearchPersonFromGraph}
              onOpenGraph={setGraphTarget}
              onOpenEntity={handleOpenEntity}
            />
          )}

          {activeTab === "notices" && (
            <NoticesPage
              notices={notices}
              engineStatus={engineStatus}
              onSelectRecord={setSelectedRecord}
            />
          )}

          {activeTab === "sql" && (
            <SqlWorkbenchPage
              engineStatus={engineStatus}
              onRetryBoot={handleRetryBoot}
              initialSql={sqlText}
              onSqlChange={setSqlText}
            />
          )}

          {activeTab === "stats" && (
            <StatsPage
              manifest={manifest}
              engineStatus={engineStatus}
              onJumpRegion={handleJumpRegion}
              onJumpSubjectYear={handleJumpSubjectYear}
              onOpenEntity={handleOpenEntity}
            />
          )}
        </>
      )}

      <ProvenanceDrawer
        record={selectedRecord}
        onClose={() => setSelectedRecord(null)}
        onFilterByPerson={handleFilterByPerson}
        onFilterBySchool={handleFilterBySchool}
        onOpenGraph={setGraphTarget}
        onOpenEntity={handleOpenEntity}
      />

      <EntityGraphModal
        target={graphTarget}
        schools={schools}
        engineStatus={engineStatus}
        onClose={() => setGraphTarget(null)}
        onChangeTarget={setGraphTarget}
        onSearchSchools={handleSearchSchools}
        onSearchPerson={handleSearchPersonFromGraph}
        onOpenEntity={handleOpenEntity}
      />
    </Layout>
  );
}
