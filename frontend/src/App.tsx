import { useCallback, useEffect, useState } from "react";
import { AskView } from "./components/AskView";
import { CompareView } from "./components/CompareView";
import { DocumentView } from "./components/DocumentView";
import { EvaluateView } from "./components/EvaluateView";
import { Header, type Tab } from "./components/Header";
import { IngestView } from "./components/IngestView";
import { MapView } from "./components/MapView";
import { PlaygroundView } from "./components/PlaygroundView";
import { Sidebar } from "./components/Sidebar";
import { SimView } from "./sim/SimView";
import { useAsk } from "./hooks/useAsk";
import { useIngest } from "./hooks/useIngest";
import { useMode } from "./lib/mode";
import { api, type AppConfig, type DocumentSummary, type Health, type Hit } from "./lib/api";

export default function App() {
  const [config, setConfig] = useState<AppConfig>();
  const [health, setHealth] = useState<Health>();
  const [healthError, setHealthError] = useState<string>();
  const [docs, setDocs] = useState<DocumentSummary[]>([]);
  const [tab, setTab] = useState<Tab>("sim");
  const [doc, setDoc] = useState<{ id: number; chunk?: number }>();
  const [notice, setNotice] = useState<string>();

  const refreshDocs = useCallback(() => {
    api.documents().then(setDocs, (e: Error) => setNotice(e.message));
  }, []);

  // documents get replaced (re-ingest, re-chunk, reset) and receive new ids: close a Document tab whose document is gone
  useEffect(() => {
    if (doc && !docs.some((d) => d.id === doc.id)) {
      setDoc(undefined);
      setTab((t) => (t === "doc" ? "ask" : t));
    }
  }, [docs, doc]);

  // Beginner mode shows only the Simulation and Ask: leave an advanced tab when switching down
  const mode = useMode();
  useEffect(() => {
    if (mode === "beginner" && !["sim", "ask", "doc"].includes(tab)) setTab("sim");
  }, [mode, tab]);

  const asker = useAsk();
  const ingester = useIngest(refreshDocs);

  useEffect(() => {
    api.config().then(setConfig, () => undefined);
    refreshDocs();
    const poll = () =>
      api.health().then(
        (h) => {
          setHealth(h);
          setHealthError(undefined);
        },
        (e: Error) => setHealthError(e.message),
      );
    poll();
    const t = setInterval(poll, 10_000);
    return () => clearInterval(t);
  }, [refreshDocs]);

  const openDoc = (id: number, chunk?: number) => {
    setDoc({ id, chunk });
    setTab("doc");
  };
  const openHit = (hit: Hit) => {
    const d = docs.find((x) => x.name === hit.document);
    if (d) openDoc(d.id, hit.chunk_index);
    else setNotice(`“${hit.document}” is no longer in the database.`);
  };
  const deleteDoc = async (id: number) => {
    try {
      await api.deleteDocument(id);
      if (doc?.id === id) {
        setDoc(undefined);
        setTab("ask");
      }
    } catch (e) {
      setNotice((e as Error).message);
    }
    refreshDocs();
  };
  const reset = async () => {
    await api.reset().catch((e: Error) => setNotice(e.message));
    setDoc(undefined);
    if (tab === "doc") setTab("ask");
    refreshDocs();
  };

  const docName = doc && docs.find((d) => d.id === doc.id)?.name;
  // changes whenever documents are added, removed or re-chunked, so maps and previews redraw
  const docsKey = docs.map((d) => `${d.id}:${d.chunks}`).join(",");
  const openMapPoint = (p: { document_id: number; chunk_index: number }) => openDoc(p.document_id, p.chunk_index);

  return (
    <div className="flex h-screen flex-col bg-slate-50 text-slate-900">
      <Header health={health} healthError={healthError} config={config} tab={tab} docName={doc && (docName ?? `#${doc.id}`)} onTab={setTab} />
      <div className="flex min-h-0 flex-1">
        {tab !== "sim" && (
        <Sidebar
          config={config}
          docs={docs}
          activeDoc={tab === "doc" ? doc?.id : undefined}
          ingesting={ingester.state.running}
          onUpload={(files, size, overlap) => {
            setTab("ingest");
            ingester.upload(files, size, overlap);
          }}
          onSamples={(size, overlap) => {
            setTab("ingest");
            ingester.ingestSamples(size, overlap);
          }}
          onOpenDoc={(id) => openDoc(id)}
          onDelete={deleteDoc}
          onReset={reset}
        />
        )}
        <main className={`min-w-0 flex-1 ${tab === "sim" ? "overflow-hidden" : "overflow-y-auto p-6"}`}>
          {notice && (
            <div className="mx-auto mb-4 flex max-w-4xl items-center rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">
              {notice}
              <button type="button" onClick={() => setNotice(undefined)} className="ml-auto text-amber-600 hover:text-amber-900">
                ×
              </button>
            </div>
          )}
          {/* kept mounted while hidden: the 3D scene is expensive to rebuild, and keeps its state */}
          <div className="h-full" hidden={tab !== "sim"}>
            <SimView active={tab === "sim"} config={config} onChanged={refreshDocs} />
          </div>
          {tab === "ask" && (
            <AskView state={asker.state} config={config} docCount={docs.length} docsKey={docsKey} onAsk={asker.ask} onStop={asker.stop} onOpenHit={openHit} />
          )}
          {tab === "compare" && <CompareView config={config} docCount={docs.length} onOpenHit={openHit} />}
          {tab === "playground" && <PlaygroundView docs={docs} refreshKey={docsKey} onChanged={refreshDocs} onOpenHit={openHit} />}
          {tab === "map" && <MapView lastQuestion={asker.state.params?.question} refreshKey={docsKey} onOpen={openMapPoint} />}
          {tab === "evaluate" && <EvaluateView docs={docs} docsKey={docsKey} onChanged={refreshDocs} />}
          {tab === "ingest" && <IngestView state={ingester.state} onOpenDoc={(id) => openDoc(id)} />}
          {tab === "doc" && doc && <DocumentView id={doc.id} chunk={doc.chunk} onDelete={deleteDoc} />}
        </main>
      </div>
    </div>
  );
}
