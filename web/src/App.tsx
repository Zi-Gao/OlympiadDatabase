import { useCallback, useEffect, useState } from "react";
import type {
  EngineStatus,
  ManifestData,
  NavTab,
  NoticeItem,
  RankingsData,
  RecordRow,
  SchoolTuple,
  SearchFilters,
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

function getInitialTab(): NavTab {
  const t = new URLSearchParams(window.location.search).get("tab");
  if (t === "rankings" || t === "notices" || t === "sql" || t === "stats") return t;
  return "search";
}

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>(getInitialTab);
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

  // Lazy-load notices.json & rankings.json only when those tabs are visited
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
    if (activeTab === "rankings" && !rankings) {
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
  }, [activeTab, manifest, notices.length, rankings]);

  const handleRetryBoot = useCallback(() => {
    sqlEngine.reset();
    columnarEngine.reset().finally(() => {
      setBootNonce((n) => n + 1);
    });
  }, []);

  // Sync filters & tab to URL query string
  useEffect(() => {
    const params = activeTab === "search" ? filtersToSearchParams(filters) : new URLSearchParams();
    if (activeTab !== "search") params.set("tab", activeTab);
    const qs = params.toString();
    const nextUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    window.history.replaceState(null, "", nextUrl);
  }, [activeTab, filters]);

  const handleOpenSql = useCallback((generatedSql: string) => {
    setSqlText(generatedSql);
    setActiveTab("sql");
  }, []);

  const handleFilterByPerson = useCallback((name: string) => {
    setFilters({ ...DEFAULT_FILTERS, name, nameMode: "exact" });
    setActiveTab("search");
  }, []);

  const handleFilterBySchool = useCallback((school: string) => {
    setFilters({ ...DEFAULT_FILTERS, school, schoolExact: true });
    setActiveTab("search");
  }, []);

  const handleSearchSchools = useCallback((schoolNames: string[]) => {
    if (schoolNames.length === 1) {
      setFilters({ ...DEFAULT_FILTERS, school: schoolNames[0], schoolExact: true });
    } else {
      setFilters({ ...DEFAULT_FILTERS, schools: schoolNames });
    }
    setActiveTab("search");
  }, []);

  const handleSearchPersonFromGraph = useCallback((name: string, schoolNames?: string[]) => {
    setFilters({
      ...DEFAULT_FILTERS,
      name,
      nameMode: "exact",
      schools: schoolNames && schoolNames.length > 0 ? schoolNames : [],
    });
    setActiveTab("search");
  }, []);

  const handleJumpRegion = useCallback((region: string) => {
    setFilters({ ...DEFAULT_FILTERS, regions: [region] });
    setActiveTab("search");
  }, []);

  return (
    <Layout
      activeTab={activeTab}
      onTabChange={setActiveTab}
      engineStatus={engineStatus}
      onRetryBoot={handleRetryBoot}
      manifest={manifest}
      dark={dark}
      onToggleDark={() => setDark((d) => !d)}
    >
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
        />
      )}

      {activeTab === "rankings" && (
        <RankingsPage
          rankings={rankings}
          onJumpSchool={handleFilterBySchool}
          onJumpPerson={handleSearchPersonFromGraph}
          onOpenGraph={setGraphTarget}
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
          onJumpRegion={handleJumpRegion}
          onJumpSchool={handleFilterBySchool}
        />
      )}

      <ProvenanceDrawer
        record={selectedRecord}
        onClose={() => setSelectedRecord(null)}
        onFilterByPerson={handleFilterByPerson}
        onFilterBySchool={handleFilterBySchool}
        onOpenGraph={setGraphTarget}
      />

      <EntityGraphModal
        target={graphTarget}
        schools={schools}
        engineStatus={engineStatus}
        onClose={() => setGraphTarget(null)}
        onChangeTarget={setGraphTarget}
        onSearchSchools={handleSearchSchools}
        onSearchPerson={handleSearchPersonFromGraph}
      />
    </Layout>
  );
}
