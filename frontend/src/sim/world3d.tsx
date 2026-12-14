/**
 * The simulation's 3D world, rendered with three.js (react-three-fiber + drei).
 *
 * A clean studio scene: one machine per stage on a light plinth, with a ring on the floor marking
 * the station the current step is about. Every object is driven by the real run: chunk cards are the real chunks, the
 * points in the glass cube are the real PCA positions of every stored vector, beams go to the
 * real search hits, and the phone shows the real answer.
 *
 * Motion is computed per frame from "time since this step started", so each step replays
 * its animation whenever you enter it, forward or back.
 */
import { Edges, Html, Line, OrbitControls, RoundedBox } from "@react-three/drei";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as THREE from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import type { MapPoint } from "../lib/api";
import type { SimAnswer, SimChunk, SimDoc } from "./useSimulation";

type V3 = [number, number, number];

/* ------------------------------------------------------------------ layout -- */

export const ST = { upload: -15, parse: -10.5, chunk: -6, embed: -1.5, db: 3.5, prompt: 8.5, llm: 13, answer: 17.5 };
const DB = { x: ST.db, y: 2.3, r: 1.55 };
const HERO_AT = [ST.upload, ST.parse, ST.chunk, ST.embed, ST.db, ST.answer, ST.embed, ST.db, ST.prompt, ST.llm, ST.answer];
const BUMP_AT: (keyof typeof ST | null)[] = [null, null, "chunk", "embed", null, null, "embed", null, null, "llm", null];

/** Camera per step: what it looks at, how far away, and from which angle (degrees). */
const CAMS: { x: number; y: number; dist: number; yaw: number; pitch: number }[] = [
  { x: ST.upload + 1.8, y: 1.6, dist: 12, yaw: 16, pitch: 17 },
  { x: (ST.parse + ST.chunk) / 2, y: 1.4, dist: 10, yaw: 8, pitch: 13 },
  { x: ST.chunk, y: 2.2, dist: 11, yaw: 6, pitch: 10 },
  { x: (ST.chunk + ST.embed) / 2 + 0.9, y: 2.9, dist: 14.5, yaw: 4, pitch: 9 },
  { x: ST.db, y: 2.2, dist: 9.5, yaw: 30, pitch: 16 },
  { x: ST.answer - 0.3, y: 2.5, dist: 7.5, yaw: -12, pitch: 8 },
  { x: ST.embed + 1, y: 2, dist: 12.5, yaw: -10, pitch: 14 },
  { x: ST.db, y: 2.2, dist: 9.5, yaw: 30, pitch: 16 },
  { x: (DB.x + ST.prompt) / 2 + 0.6, y: 2.5, dist: 10.5, yaw: -4, pitch: 8 },
  { x: (ST.llm + ST.answer) / 2 - 0.6, y: 2.3, dist: 11.5, yaw: 2, pitch: 8 },
  { x: ST.answer - 0.3, y: 2.5, dist: 7, yaw: -12, pitch: 8 },
];

const MAX_TILES = 36;
const MAX_DOTS = 400;

/* ------------------------------------------------------------------ timing -- */

/** Shared clock: seconds since the current step began. */
const StepClock = createContext<{ start: React.MutableRefObject<number>; reduced: boolean }>({ start: { current: 0 }, reduced: false });
const useStepClock = () => useContext(StepClock);
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3);
const easeIn = (t: number) => t * t * t;
const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeBack = (t: number) => {
  const c = 1.70158;
  return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2);
};
const tmp = new THREE.Vector3();

/** Glides its children to `to` (and `scale`) after `delay` seconds into the step. */
function Mover(props: { to: V3; scale?: number; delay?: number; speed?: number; children: ReactNode; from?: V3 }) {
  const { to, scale = 1, delay = 0, speed = 4.5, children, from } = props;
  const ref = useRef<THREE.Group>(null);
  const clock = useStepClock();
  useLayoutEffect(() => {
    const g = ref.current;
    if (!g) return;
    g.position.set(...(from ?? to));
    g.scale.setScalar(Math.max(scale, 1e-4));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useFrame((state, dt) => {
    const g = ref.current;
    if (!g) return;
    if (clock.reduced) {
      g.position.set(...to);
      g.scale.setScalar(Math.max(scale, 1e-4));
      return;
    }
    if (state.clock.elapsedTime - clock.start.current < delay) return;
    const k = 1 - Math.exp(-speed * Math.min(dt, 0.5));
    g.position.lerp(tmp.set(...to), k);
    g.scale.setScalar(Math.max(1e-4, g.scale.x + (scale - g.scale.x) * k));
  });
  return <group ref={ref}>{children}</group>;
}

/* ------------------------------------------------------------------ labels -- */

/**
 * drei's <Html>, always mounted into one fixed overlay element. Left to itself it mounts into the
 * canvas parent first and moves to `events.connected` a frame later, which remounts every label.
 */
const Overlay = createContext<React.RefObject<HTMLDivElement | null> | null>(null);
/**
 * How much larger panels drawn on 3D surfaces are rendered than they appear. drei places them
 * with a CSS 3D transform, and the browser rasterises the text at the element's own CSS size,
 * then stretches that bitmap; zooming in made it blurry. Laying the panel out SHARP times
 * larger (CSS zoom) and shrinking it back by the same factor keeps text crisp up to that zoom.
 */
const SHARP = 4;

function H(props: React.ComponentProps<typeof Html>) {
  const portal = useContext(Overlay);
  const { transform, distanceFactor, children, ...rest } = props;
  const target = (portal ?? undefined) as React.MutableRefObject<HTMLElement> | undefined;
  if (!transform) return <Html {...rest} distanceFactor={distanceFactor} portal={target}>{children}</Html>;
  return (
    <Html {...rest} transform distanceFactor={(distanceFactor ?? 10) / SHARP} portal={target}>
      <div style={{ zoom: SHARP }}>{children}</div>
    </Html>
  );
}

/* ------------------------------------------------------------------ props -- */

/** How the vector database is drawn: a 3D scatter, a flat 2D map, or a nearest-neighbour graph. */
export type PlotMode = "3d" | "2d" | "graph";
const PLOT_MODES: { id: PlotMode; label: string; note: string }[] = [
  { id: "3d", label: "3D scatter", note: "Axes are the 3 directions in which the 768 numbers vary most (PCA). Lines drop each point to the floor." },
  { id: "2d", label: "2D map", note: "The same points flattened onto the 2 main directions." },
  { id: "graph", label: "Neighbour graph", note: "Each point is linked to its 3 nearest neighbours in this view." },
];

export interface World3DProps {
  active?: boolean;
  step: number;
  doc?: SimDoc;
  answer?: SimAnswer;
  chat: ReactNode;
  onOpenDoc: () => void;
  /** the "Choose a file" button on the desk was clicked */
  onPickFile?: () => void;
  onZoomIn?: () => void;
  /** a chunk card or point was clicked: its position in doc.chunks */
  onPickChunk?: (i: number) => void;
  picked?: number;
}

/* ------------------------------------------------------------------ root -- */

export function World3D(props: World3DProps) {
  const { step, doc, answer, active = true } = props;
  const activeRef = useRef(active);
  activeRef.current = active;
  const controls = useRef<OrbitControlsImpl | null>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [resetTick, setResetTick] = useState(0);
  const [plot, setPlot] = useState<PlotMode>("3d");
  const reduced = useMemo(() => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches, []);

  const dolly = (f: number) => {
    const c = controls.current;
    if (!c) return;
    const off = c.object.position.clone().sub(c.target);
    const d = THREE.MathUtils.clamp(off.length() / f, c.minDistance, c.maxDistance);
    c.object.position.copy(c.target).add(off.setLength(d));
    c.update();
  };

  // keyboard zoom: + / − / 0
  const dollyRef = useRef(dolly);
  dollyRef.current = dolly;
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (!activeRef.current || (e.target instanceof Element && e.target.closest("input, textarea, select"))) return;
      if (e.key === "+" || e.key === "=") dollyRef.current(1.2);
      else if (e.key === "-" || e.key === "_") dollyRef.current(1 / 1.2);
      else if (e.key === "0") setResetTick((t) => t + 1);
    };
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, []);

  // facts about the scene, for tests and screen readers
  const beams = step >= 7 && step <= 8 ? (answer?.hits?.length ?? 0) : 0;
  const tiles = step >= 2 ? Math.min(MAX_TILES, doc?.chunks.length ?? 0) : 0;

  return (
    <div
      className="world3d"
      role="img"
      aria-label="3D view of the RAG pipeline. Drag to look around, scroll or pinch to zoom, double-click to reset."
      data-step={step}
      data-tiles={tiles}
      data-beams={beams}
      onDoubleClick={(e) => {
        if (!(e.target as Element).closest("button, [data-clickable]")) setResetTick((t) => t + 1);
      }}
    >
      <Canvas frameloop={active ? "always" : "never"} shadows dpr={[1, 2]} camera={{ fov: 42, near: 0.1, far: 400, position: [ST.upload, 4, 12] }} gl={{ antialias: true, alpha: true }}>
        <Overlay.Provider value={overlay}>
          <Scene {...props} plot={plot} controls={controls} onZoom={setZoom} resetTick={resetTick} reduced={reduced} />
        </Overlay.Provider>
      </Canvas>
      <div ref={overlay} className="world3d__overlay" />
      {(step === 4 || step === 7) && doc && (
        <>
          <div className="plotmode" role="radiogroup" aria-label="Chart type">
            {PLOT_MODES.map((m) => (
              <button key={m.id} type="button" role="radio" aria-checked={plot === m.id} className={plot === m.id ? "is-on" : ""} onClick={() => setPlot(m.id)}>
                {m.label}
              </button>
            ))}
          </div>
          <Legend doc={doc} answer={answer} showHits={step === 7} note={PLOT_MODES.find((m) => m.id === plot)!.note} />
        </>
      )}
      <div className="zoombar" role="group" aria-label="Zoom the 3D view">
        <button type="button" onClick={() => dolly(1.25)} aria-label="Zoom in" title="Zoom in (+ or mouse wheel)">+</button>
        <span className="zoombar__level">{Math.round(zoom * 100)}%</span>
        <button type="button" onClick={() => dolly(1 / 1.25)} aria-label="Zoom out" title="Zoom out (− or mouse wheel)">−</button>
        <button type="button" className="zoombar__reset" onClick={() => setResetTick((t) => t + 1)} aria-label="Reset view" title="Reset view (0 or double-click)">⟲</button>
      </div>
    </div>
  );
}

function Legend({ doc, answer, showHits, note }: { doc: SimDoc; answer?: SimAnswer; showHits: boolean; note: string }) {
  const others = [...new Set(doc.points.filter((p) => p.document_id !== doc.documentId).map((p) => p.document))];
  return (
    <div className="legend" aria-label="Legend">
      <span><i style={{ background: MINE_COLOR }} />{doc.name} ({doc.points.filter((p) => p.document_id === doc.documentId).length})</span>
      {others.map((n, k) => (
        <span key={n}><i style={{ background: DOC_COLORS[k % DOC_COLORS.length] }} />{n} ({doc.points.filter((p) => p.document === n).length})</span>
      ))}
      {showHits && answer?.hits && (
        <>
          <span><i style={{ background: "#ff4b55" }} />your question</span>
          <span><i style={{ background: KEPT_COLOR }} />close enough → used</span>
          <span><i style={{ background: "#9ca3af" }} />too far → dropped</span>
        </>
      )}
      <small className="legend__note">{note}</small>
    </div>
  );
}

/* ------------------------------------------------------------------ scene -- */

function Scene(props: World3DProps & { plot: PlotMode; controls: React.MutableRefObject<OrbitControlsImpl | null>; onZoom: (z: number) => void; resetTick: number; reduced: boolean }) {
  const { step, doc, answer, chat, onOpenDoc, onPickFile, onZoomIn, onPickChunk, picked, controls, onZoom, resetTick, reduced, plot } = props;
  const start = useRef(0);
  const clock = useThree((s) => s.clock);
  useLayoutEffect(() => {
    start.current = clock.elapsedTime;
  }, [step, clock]);

  return (
    <StepClock.Provider value={{ start, reduced }}>
      <CameraRig step={step} controls={controls} onZoom={onZoom} onZoomIn={onZoomIn} resetTick={resetTick} />
      <hemisphereLight args={["#ffffff", "#cbd5e1", 1.25]} />
      <directionalLight
        position={[8, 16, 10]}
        intensity={1.7}
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-camera-left={-26}
        shadow-camera-right={26}
        shadow-camera-top={12}
        shadow-camera-bottom={-12}
        shadow-bias={-0.0004}
      />
      <fog attach="fog" args={["#e4e9f2", 38, 90]} />
      <Studio />
      <NearX.Provider value={HERO_AT[step]}>
        <Stations step={step} plot={plot} />
      </NearX.Provider>
      <Focus step={step} />
      <UploadDesk step={step} doc={doc} onPickFile={onPickFile} />
      <Paper step={step} doc={doc} onOpen={onOpenDoc} />
      <Chunks step={step} doc={doc} answer={answer} onPick={onPickChunk} picked={picked} plot={plot} />
      <Question step={step} doc={doc} answer={answer} />
      <PromptBoard step={step} answer={answer} />
      <PromptFeed step={step} answer={answer} />
      <Generate step={step} answer={answer} />
      <Streams step={step} doc={doc} answer={answer} />
      <Phone chat={chat} step={step} />
    </StepClock.Provider>
  );
}

/* ------------------------------------------------------------------ camera -- */

function CameraRig(props: { step: number; controls: React.MutableRefObject<OrbitControlsImpl | null>; onZoom: (z: number) => void; onZoomIn?: () => void; resetTick: number }) {
  const { step, controls, onZoom, onZoomIn, resetTick } = props;
  const { camera } = useThree();
  const flying = useRef(1);
  const goal = useRef({ target: new THREE.Vector3(), pos: new THREE.Vector3(), dist: 9 });
  const { reduced } = useStepClock();

  useEffect(() => {
    const c = CAMS[step];
    const yaw = THREE.MathUtils.degToRad(c.yaw);
    const pitch = THREE.MathUtils.degToRad(c.pitch);
    goal.current.target.set(c.x, c.y, 0);
    goal.current.pos.set(c.x + Math.sin(yaw) * Math.cos(pitch) * c.dist, c.y + Math.sin(pitch) * c.dist, Math.cos(yaw) * Math.cos(pitch) * c.dist);
    goal.current.dist = c.dist;
    flying.current = 0;
  }, [step, resetTick]);

  // stop the fly-in as soon as the user grabs the camera
  useEffect(() => {
    const c = controls.current;
    if (!c) return;
    const stop = () => (flying.current = 1);
    c.addEventListener("start", stop);
    return () => c.removeEventListener("start", stop);
  });

  const lastZoom = useRef(1);
  const zoomedIn = useRef(false);
  useFrame((_, dt) => {
    const c = controls.current;
    if (!c) return;
    if (flying.current < 1) {
      flying.current = reduced ? 1 : Math.min(1, flying.current + dt / 1.3);
      const k = reduced ? 1 : 1 - Math.exp(-5 * Math.min(dt, 0.5));
      c.target.lerp(goal.current.target, k);
      camera.position.lerp(goal.current.pos, k);
      if (flying.current >= 1) {
        c.target.copy(goal.current.target);
        camera.position.copy(goal.current.pos);
      }
      c.update();
    }
    const z = goal.current.dist / camera.position.distanceTo(c.target);
    if (Math.abs(z - lastZoom.current) > 0.01) {
      lastZoom.current = z;
      onZoom(z);
      if (z > 1.15 && !zoomedIn.current && flying.current >= 1) {
        zoomedIn.current = true;
        onZoomIn?.();
      }
    }
  });

  return (
    <OrbitControls
      ref={controls as never}
      makeDefault
      enableDamping
      dampingFactor={0.08}
      minDistance={2.5}
      maxDistance={34}
      maxPolarAngle={Math.PI / 2 - 0.05}
      zoomSpeed={0.8}
    />
  );
}

/* ------------------------------------------------------------------ landscape -- */

/** A clean studio floor: a light plinth with the data track running along the front. */
function Studio() {
  return (
    <group>
      <mesh position={[1.5, -0.6, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[240, 240]} />
        <meshStandardMaterial color="#e6ebf3" roughness={1} />
      </mesh>
      <RoundedBox args={[42, 0.6, 11]} radius={0.25} smoothness={4} position={[1.5, -0.3, 0]} receiveShadow>
        <meshStandardMaterial color="#f8fafc" roughness={0.85} />
      </RoundedBox>
      {/* the track the data travels along */}
      <mesh position={[1.5, 0.012, 2.6]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
        <planeGeometry args={[35, 0.5]} />
        <meshStandardMaterial color="#e0e7ff" roughness={0.9} />
      </mesh>
      {Array.from({ length: 34 }, (_, i) => (
        <mesh key={i} position={[ST.upload - 1 + i * 1.03, 0.016, 2.6]} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[0.5, 0.06]} />
          <meshBasicMaterial color="#a5b4fc" />
        </mesh>
      ))}
    </group>
  );
}

/** Marks the station the current step is about: a soft ring on the floor that glides between stations. */
function Focus({ step }: { step: number }) {
  const ref = useRef<THREE.Group>(null);
  const mat = useRef<THREE.MeshBasicMaterial>(null);
  const clock = useStepClock();
  useFrame((state, dt) => {
    const g = ref.current;
    if (!g) return;
    const target = HERO_AT[step];
    g.position.x = clock.reduced ? target : THREE.MathUtils.damp(g.position.x, target, 5, Math.min(dt, 0.5));
    if (mat.current) mat.current.opacity = 0.35 + Math.sin(state.clock.elapsedTime * 2.2) * 0.12;
  });
  return (
    <group ref={ref} position={[HERO_AT[step], 0.02, 0.2]}>
      <mesh rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[1.55, 1.7, 64]} />
        <meshBasicMaterial ref={mat} color="#6366f1" transparent depthWrite={false} />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[1.55, 64]} />
        <meshBasicMaterial color="#6366f1" transparent opacity={0.06} depthWrite={false} />
      </mesh>
    </group>
  );
}

/* ------------------------------------------------------------------ stations -- */

const NearX = createContext(0);
function Sign({ at, n, text }: { at: V3; n: string; text: string }) {
  const near = Math.abs(useContext(NearX) - at[0]) < 3;
  return (
    <H position={at} center zIndexRange={[10, 0]} className="sign3d-wrap">
      <div className={`sign3d ${near ? "" : "is-far"}`}>
        <b>{n}</b>
        {text}
      </div>
    </H>
  );
}

/** A machine: a rounded block with a lit slot that pulses while it works, and a small lift when its step starts. */
function Block(props: { x: number; size: V3; color: string; label: ReactNode; bump: boolean; busy?: boolean }) {
  const { x, size, color, label, bump, busy } = props;
  const ref = useRef<THREE.Group>(null);
  const glow = useRef<THREE.MeshStandardMaterial>(null);
  const clock = useStepClock();
  useFrame((state) => {
    const g = ref.current;
    if (!g) return;
    const t = state.clock.elapsedTime - clock.start.current;
    let y = 0;
    let sx = 1;
    if (bump && !clock.reduced && t > 0.75 && t < 1.25) {
      const p = (t - 0.75) / 0.5;
      y = Math.sin(p * Math.PI) * 0.12;
      sx = 1;
    }
    g.position.y = size[1] / 2 + 0.08 + y;
    g.scale.set(sx, 1 / sx, sx);
    if (glow.current) glow.current.emissiveIntensity = busy ? 0.35 + Math.sin(state.clock.elapsedTime * 6) * 0.25 : 0;
  });
  return (
    <group position={[x, 0, 0]}>
      <group ref={ref}>
        <RoundedBox args={size} radius={0.12} smoothness={4} castShadow receiveShadow>
          <meshStandardMaterial color={color} roughness={0.35} metalness={0.15} />
        </RoundedBox>
        {/* a lit slot on the front: glows while working */}
        <mesh position={[0, -size[1] * 0.18, size[2] / 2 + 0.01]}>
          <boxGeometry args={[size[0] * 0.55, 0.16, 0.04]} />
          <meshStandardMaterial ref={glow} color="#0f172a" emissive="#a5b4fc" emissiveIntensity={0} />
        </mesh>
        <H position={[0, size[1] * 0.12, size[2] / 2 + 0.02]} transform distanceFactor={size[0] * 2.4} zIndexRange={[5, 0]} pointerEvents="none">
          <div className="block3d__label">{label}</div>
        </H>
      </group>
    </group>
  );
}

function Stations({ step, plot }: { step: number; plot: PlotMode }) {
  return (
    <group>
      {/* 1 upload: an intake desk */}
      <group position={[ST.upload, 0, 0]}>
        <RoundedBox args={[2.6, 0.9, 1.6]} radius={0.08} smoothness={3} position={[0, 0.45, 0]} castShadow receiveShadow>
          <meshStandardMaterial color="#cbd5e1" roughness={0.6} />
        </RoundedBox>
        <mesh position={[0, 0.91, 0]} receiveShadow>
          <boxGeometry args={[2.7, 0.04, 1.7]} />
          <meshStandardMaterial color="#94a3b8" roughness={0.5} />
        </mesh>
      </group>
      <Sign at={[ST.upload, 3.25, 0]} n="1" text="Upload" />

      <Block x={ST.parse} size={[1.8, 1.6, 1.4]} color="#334155" label="PARSER" bump={BUMP_AT[step] === "parse"} busy={step === 1} />
      <mesh position={[ST.parse, 1.69, 0]}>
        <boxGeometry args={[1.35, 0.02, 0.14]} />
        <meshBasicMaterial color="#020617" />
      </mesh>
      <Sign at={[ST.parse, 2.6, 0]} n="2" text="Read text" />
      <Block x={ST.chunk} size={[1.8, 1.6, 1.4]} color="#0f766e" label="CHUNKER" bump={BUMP_AT[step] === "chunk"} busy={step === 2} />
      <Sign at={[ST.chunk, 2.6, 0]} n="3" text="Chunk" />
      <Block x={ST.embed} size={[2, 1.8, 1.5]} color="#4f46e5" label={<>EMBEDDING<br />MODEL</>} bump={BUMP_AT[step] === "embed"} busy={step === 3 || step === 6} />
      <Sign at={[ST.embed, 2.8, 0]} n="4 · 7" text="Embed" />

      {/* vector database: a glass cube on a stone pedestal */}
      <mesh position={[DB.x, 0.2, 0]} castShadow receiveShadow>
        <cylinderGeometry args={[1.5, 1.7, 0.35, 32]} />
        <meshStandardMaterial color="#cbd5e1" roughness={0.6} />
      </mesh>
      <PlotFrame active={step === 4 || step === 7} plot={plot} />
      <Sign at={[ST.db, DB.y + DB.r + 0.8, 0]} n="5 · 8" text="Vector database" />

      <Block x={ST.llm} size={[2.2, 2.2, 2.2]} color="#1e293b" label={<span style={{ fontSize: 40 }}>LLM</span>} bump={BUMP_AT[step] === "llm"} busy={step === 9} />
      <Sign at={[ST.llm, 3.2, 0]} n="10" text="Generate" />
      <Sign at={[ST.prompt, 4.4, 0]} n="9" text="Build prompt" />
      <Sign at={[ST.answer, 4.6, 0]} n="6 · 11" text="You" />
    </group>
  );
}

/**
 * The vector database drawn as a chart: white panels with a grid on the back walls, and labelled
 * axes along the edges. In the 2D map only the back panel remains, at the plane the points flatten to.
 */
function PlotFrame({ active, plot }: { active: boolean; plot: PlotMode }) {
  const s = DB.r * 2 + 0.4;
  const h = s / 2;
  const flat = plot === "2d";
  const back = flat ? -0.04 : -h;
  const zf = flat ? 0 : h; // the front edge the axes run along
  const axis = (from: V3, to: V3, key: string) => {
    const mid: V3 = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2, (from[2] + to[2]) / 2];
    const len = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]);
    const size: V3 = [to[0] !== from[0] ? len : 0.03, to[1] !== from[1] ? len : 0.03, to[2] !== from[2] ? len : 0.03];
    return (
      <mesh key={key} position={mid}>
        <boxGeometry args={size} />
        <meshBasicMaterial color="#475569" />
      </mesh>
    );
  };
  const ticks = [-1, -0.5, 0, 0.5, 1];
  return (
    <group position={[DB.x, DB.y, 0]}>
      {/* back wall */}
      <mesh position={[0, 0, back]} receiveShadow>
        <planeGeometry args={[s, s]} />
        <meshStandardMaterial color="#ffffff" transparent opacity={active ? 0.92 : 0.75} roughness={1} />
      </mesh>
      <gridHelper args={[s, 10, "#cbd5e1", "#e2e8f0"]} rotation={[Math.PI / 2, 0, 0]} position={[0, 0, back + 0.006]} />
      {!flat && (
        <>
          {/* floor */}
          <mesh position={[0, -h, 0]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
            <planeGeometry args={[s, s]} />
            <meshStandardMaterial color="#f8fafc" transparent opacity={0.92} roughness={1} />
          </mesh>
          <gridHelper args={[s, 10, "#cbd5e1", "#e2e8f0"]} position={[0, -h + 0.006, 0]} />
          {/* left wall */}
          <mesh position={[-h, 0, 0]} rotation={[0, Math.PI / 2, 0]} receiveShadow>
            <planeGeometry args={[s, s]} />
            <meshStandardMaterial color="#ffffff" transparent opacity={0.8} roughness={1} />
          </mesh>
          <gridHelper args={[s, 10, "#cbd5e1", "#e2e8f0"]} rotation={[0, 0, Math.PI / 2]} position={[-h + 0.006, 0, 0]} />
          {axis([-h, -h, -h], [-h, -h, h], "z")}
        </>
      )}
      {axis([-h, -h, zf], [h, -h, zf], "x")}
      {axis([-h, -h, zf], [-h, h, zf], "y")}
      {/* tick marks */}
      {ticks.map((t) => (
        <group key={t}>
          <mesh position={[t * h * 0.92, -h - 0.06, zf]}>
            <boxGeometry args={[0.02, 0.12, 0.02]} />
            <meshBasicMaterial color="#475569" />
          </mesh>
          <mesh position={[-h - 0.06, t * h * 0.92, zf]}>
            <boxGeometry args={[0.12, 0.02, 0.02]} />
            <meshBasicMaterial color="#475569" />
          </mesh>
        </group>
      ))}
      <H position={[h + 0.25, -h, zf]} center distanceFactor={8} zIndexRange={[4, 0]} pointerEvents="none">
        <span className="axis3d">PC1</span>
      </H>
      <H position={[-h, h + 0.25, zf]} center distanceFactor={8} zIndexRange={[4, 0]} pointerEvents="none">
        <span className="axis3d">PC2</span>
      </H>
      <H position={[-h, -h, -h - 0.3]} center distanceFactor={8} zIndexRange={[4, 0]} pointerEvents="none">
        <span className="axis3d" hidden={flat}>PC3</span>
      </H>
    </group>
  );
}

/* ------------------------------------------------------------------ document -- */

/** Where an upload is, from the events the backend has streamed so far: 0..1 and a label. */
function uploadProgress(d: SimDoc): { p: number; stage: number; label: string } {
  if (d.documentId != null) return { p: 1, stage: 4, label: "Stored" };
  if (d.embedDone > 0 && d.chunks.length) return { p: 0.35 + 0.55 * (d.embedDone / d.chunks.length), stage: 3, label: `Embedding ${d.embedDone} of ${d.chunks.length} chunks` };
  if (d.chunks.length) return { p: 0.3, stage: 2, label: `Cut into ${d.chunks.length} chunks` };
  if (d.chars != null) return { p: 0.18, stage: 1, label: "Reading the text" };
  return { p: 0.06, stage: 0, label: "Uploading" };
}
const UPLOAD_STAGES = ["Upload", "Parse", "Chunk", "Embed", "Store"];

/**
 * The upload desk before the document exists.
 * Waiting: an outlined page hovers over the desk with an arrow rising through it and soft rings
 * spreading on the desk top, plus a "Choose a file" button.
 * Uploading: the page fills in line by line as the backend reports progress, a scan bar sweeps
 * it, and small particles rise from the desk into it. A card shows the real stage and percentage.
 */
function UploadDesk({ step, doc, onPickFile }: { step: number; doc?: SimDoc; onPickFile?: () => void }) {
  const waiting = step === 0 && (!doc || (!doc.running && doc.documentId == null));
  const busy = step === 0 && !!doc?.running && doc.documentId == null;
  const prog = doc ? uploadProgress(doc) : { p: 0, stage: 0, label: "" };
  const clock = useStepClock();
  const page = useRef<THREE.Group>(null);
  const arrow = useRef<THREE.Group>(null);
  const arrowMat = useRef<THREE.MeshBasicMaterial>(null);
  const rings = useRef<(THREE.Mesh | null)[]>([]);
  const fill = useRef<THREE.MeshBasicMaterial>(null);
  const scan = useRef<THREE.Mesh>(null);
  const lines = useRef<(THREE.Mesh | null)[]>([]);
  const bits = useRef<(THREE.Mesh | null)[]>([]);
  const shown = useRef(0);
  const bar = useRef<HTMLDivElement>(null);
  const pct = useRef<HTMLSpanElement>(null);
  const LINES = 11;
  const BITS = 18;

  useFrame((state, dt) => {
    const el = state.clock.elapsedTime;
    // the displayed progress eases toward the real one, so the bar never jumps
    shown.current = busy ? THREE.MathUtils.damp(shown.current, prog.p, 4, Math.min(dt, 0.5)) : 0;
    const p = shown.current;
    if (bar.current) bar.current.style.width = `${Math.round(p * 100)}%`;
    if (pct.current) pct.current.textContent = `${Math.round(p * 100)}%`;
    if (page.current) {
      page.current.visible = waiting || busy;
      page.current.position.y = 2.1 + (waiting && !clock.reduced ? Math.sin(el * 1.8) * 0.07 : 0.2);
    }
    if (arrow.current && arrowMat.current) {
      const q = clock.reduced ? 0.5 : (el * 0.6) % 1;
      arrow.current.visible = waiting;
      arrow.current.position.y = -0.35 + q * 0.6;
      arrowMat.current.opacity = Math.sin(q * Math.PI) * 0.9;
    }
    rings.current.forEach((m, i) => {
      if (!m) return;
      const q = (el * 0.5 + i * 0.5) % 1;
      m.visible = waiting && !clock.reduced;
      m.scale.setScalar(0.6 + q * 0.9);
      (m.material as THREE.MeshBasicMaterial).opacity = (1 - q) * 0.45;
    });
    if (fill.current) fill.current.opacity = busy ? 0.35 + p * 0.65 : 0.06;
    lines.current.forEach((m, i) => {
      if (m) m.visible = busy && i < Math.floor(p * (LINES + 1));
    });
    if (scan.current) {
      scan.current.visible = busy && !clock.reduced;
      scan.current.position.y = 0.7 - ((el * 0.9) % 1) * 1.4;
    }
    bits.current.forEach((m, i) => {
      if (!m) return;
      const q = (el * 0.7 + i / BITS) % 1;
      m.visible = busy && !clock.reduced;
      const a = i * 2.39;
      m.position.set(Math.cos(a) * 0.55 * (1 - q), 0.98 + q * 1.1, Math.sin(a) * 0.35 * (1 - q) + 0.1);
      m.scale.setScalar(1 - q * 0.6);
      m.rotation.set(el * 2 + i, el * 3 + i, 0);
    });
  });

  return (
    <group position={[ST.upload, 0, 0]}>
      {/* the page being asked for / being assembled */}
      <group ref={page} position={[0, 2.1, 0]} rotation={[-0.12, 0.15, 0]} visible={false}>
        <mesh>
          <planeGeometry args={[1.2, 1.55]} />
          <meshBasicMaterial ref={fill} color="#ffffff" transparent opacity={0.06} side={THREE.DoubleSide} depthWrite={false} />
          <Edges color="#6366f1" />
        </mesh>
        {Array.from({ length: LINES }, (_, i) => (
          <mesh key={i} ref={(m) => void (lines.current[i] = m)} position={[-0.45 + (0.9 * (i % 3 === 2 ? 0.6 : 0.95)) / 2, 0.6 - i * 0.11, 0.005]} visible={false}>
            <planeGeometry args={[0.9 * (i % 3 === 2 ? 0.6 : 0.95), i === 0 ? 0.07 : 0.035]} />
            <meshBasicMaterial color={i === 0 ? "#0f766e" : "#cbd5e1"} />
          </mesh>
        ))}
        <mesh ref={scan} position={[0, 0, 0.01]} visible={false}>
          <planeGeometry args={[1.2, 0.05]} />
          <meshBasicMaterial color="#6366f1" transparent opacity={0.55} />
        </mesh>
        {/* upload arrow */}
        <group ref={arrow} visible={false}>
          <mesh position={[0, 0.12, 0.02]}>
            <coneGeometry args={[0.16, 0.24, 24]} />
            <meshBasicMaterial ref={arrowMat} color="#4f46e5" transparent />
          </mesh>
          <mesh position={[0, -0.1, 0.02]}>
            <boxGeometry args={[0.07, 0.26, 0.02]} />
            <meshBasicMaterial color="#4f46e5" transparent opacity={0.6} />
          </mesh>
        </group>
      </group>
      {/* rings spreading on the desk top */}
      {[0, 1].map((i) => (
        <mesh key={i} ref={(m) => void (rings.current[i] = m)} position={[0, 0.94, 0]} rotation={[-Math.PI / 2, 0, 0]} visible={false}>
          <ringGeometry args={[0.7, 0.76, 48]} />
          <meshBasicMaterial color="#6366f1" transparent depthWrite={false} />
        </mesh>
      ))}
      {/* data rising into the page */}
      {Array.from({ length: BITS }, (_, i) => (
        <mesh key={i} ref={(m) => void (bits.current[i] = m)} visible={false}>
          <boxGeometry args={[0.06, 0.06, 0.06]} />
          <meshBasicMaterial color={i % 3 ? "#818cf8" : "#4f46e5"} />
        </mesh>
      ))}
      <H position={[0, 0.5, 0.95]} center distanceFactor={8} zIndexRange={[20, 0]}>
        <div className="upload3d" hidden={!waiting && !busy}>
          {busy && doc ? (
            <div className="upload3d__card" role="status" aria-live="polite">
              <div className="upload3d__top">
                <b title={doc.name}>{doc.name}</b>
                <span ref={pct}>0%</span>
              </div>
              <div className="upload3d__bar"><i ref={bar} /></div>
              <div className="upload3d__steps">
                {UPLOAD_STAGES.map((n, i) => (
                  <span key={n} className={i < prog.stage ? "is-done" : i === prog.stage ? "is-now" : ""}>{n}</span>
                ))}
              </div>
              <small>{prog.label}…</small>
            </div>
          ) : (
            <button type="button" className="upload3d__btn" data-clickable onClick={onPickFile} hidden={!onPickFile}>
              <span aria-hidden="true">↑</span> Choose a file
            </button>
          )}
        </div>
      </H>
    </group>
  );
}

function Paper({ step, doc, onOpen }: { step: number; doc?: SimDoc; onOpen: () => void }) {
  const has = !!doc && doc.documentId != null;
  const ref = useRef<THREE.Group>(null);
  const clock = useStepClock();
  const lines = useMemo(() => (doc?.text ?? "").split("\n").filter((l) => l.trim()).slice(0, 12).map((l) => Math.min(1, 0.35 + l.length / 90)), [doc?.text]);
  const readyAt = useRef<number | null>(null);
  useFrame((state) => {
    const g = ref.current;
    if (!g) return;
    if (!has) readyAt.current = null;
    else if (readyAt.current == null) readyAt.current = state.clock.elapsedTime;
    const t = state.clock.elapsedTime - Math.max(clock.start.current, readyAt.current ?? 0);
    if (step === 0) {
      // the finished page settles from where it was assembled onto the desk, with a soft landing
      const p = clock.reduced ? 1 : clamp01(t / 0.55);
      const y = 1.95 + (1 - easeOut(p)) * 0.45;
      const land = t - 0.55;
      const sq = !clock.reduced && land > 0 && land < 0.3 ? Math.sin((land / 0.3) * Math.PI) * 0.05 : 0;
      g.position.set(ST.upload, y + 0.0, 0);
      g.scale.set(1 + sq, 1 - sq, 1);
      g.rotation.set(-0.12, 0.15, 0);
    } else if (step === 1 && !clock.reduced) {
      // drop from above onto the parser's top slot, settle, then get pulled down into the shredder
      g.scale.setScalar(1);
      if (t < 0.8) {
        const p = easeIn(clamp01(t / 0.8));
        g.position.set(ST.parse, 7.5 - p * 5.1, 0);
        g.rotation.set(0, 0, Math.sin(t * 9) * 0.12 * (1 - p));
      } else {
        const land = t - 0.8;
        const sq = land < 0.3 ? Math.sin((land / 0.3) * Math.PI) * 0.06 : 0;
        const sink = clamp01((t - 1.25) / 1.6); // fed in at a steady pace
        const shake = sink > 0 && sink < 1 ? Math.sin(state.clock.elapsedTime * 60) * 0.015 : 0;
        g.position.set(ST.parse + shake, 2.4 - sink * 1.65, 0);
        g.scale.set(1, 1 - sq, 1);
        g.rotation.set(0, 0, 0);
      }
    } else {
      g.scale.setScalar(0.0001);
    }
  });
  // drei's <Html> warns when it is unmounted mid-render, so labels stay mounted and are hidden instead
  const on = has && step === 0;
  return (
    <group ref={ref} visible={has && step <= 1}>
      <mesh castShadow onClick={(e) => on && (e.stopPropagation(), onOpen())} onPointerOver={() => (document.body.style.cursor = "pointer")} onPointerOut={() => (document.body.style.cursor = "")}>
        <boxGeometry args={[1.2, 1.55, 0.04]} />
        <meshStandardMaterial color="#fbf8ef" roughness={0.9} />
      </mesh>
      <mesh position={[-0.1, 0.62, 0.025]}>
        <planeGeometry args={[0.8, 0.09]} />
        <meshBasicMaterial color="#0f766e" />
      </mesh>
      {lines.map((w, i) => (
        <ScanLine key={i} i={i} w={w} scanning={step === 1} />
      ))}
      <H position={[0, -0.95, 0.05]} center distanceFactor={8} zIndexRange={[20, 0]}>
        <button type="button" className="paper3d__btn" data-clickable aria-label="Click to read the whole document" onClick={onOpen} hidden={!on}>
          📖 Click to read
        </button>
      </H>
    </group>
  );
}

function ScanLine({ i, w, scanning }: { i: number; w: number; scanning: boolean }) {
  const m = useRef<THREE.MeshBasicMaterial>(null);
  const clock = useStepClock();
  useFrame((state) => {
    if (!m.current) return;
    const t = state.clock.elapsedTime - clock.start.current;
    const on = !scanning || clock.reduced || t > 1 + i * 0.12;
    m.current.color.set(on ? (scanning ? "#2b2b2b" : "#c8c3b5") : "#ece6d6");
  });
  return (
    <mesh position={[-0.5 + (0.95 * w) / 2, 0.45 - i * 0.095, 0.025]}>
      <planeGeometry args={[0.95 * w, 0.04]} />
      <meshBasicMaterial ref={m} color="#c8c3b5" />
    </mesh>
  );
}

/* ------------------------------------------------------------------ chunks + points -- */

function useSpace(points: MapPoint[], plot: PlotMode = "3d") {
  return useMemo(() => {
    // each axis is stretched to fill the cube, so clusters are easy to see (PCA axes have very different spreads)
    const ext = (f: (p: MapPoint) => number) => Math.max(1e-6, ...points.map((p) => Math.abs(f(p))));
    const mx = ext((p) => p.x);
    const my = ext((p) => p.y);
    const mz = ext((p) => p.z ?? 0);
    const c = (v: number, m: number) => Math.max(-1.05, Math.min(1.05, (v / m) * 0.92));
    const pos = (p: { x: number; y: number; z?: number }): V3 => [DB.x + c(p.x, mx) * DB.r, DB.y + c(p.y, my) * DB.r, plot === "2d" ? 0 : c(p.z ?? 0, mz) * DB.r];
    const hue = (p: { x: number; y: number }) => ((c(p.x, mx) + 1) * 110 + (c(p.y, my) + 1) * 70 + 140) % 360;
    return { pos, hue };
  }, [points, plot]);
}

/** Seconds between two chunks leaving the chunker, and when the first one leaves. */
const EJECT_GAP = 0.13;
const EJECT_START = 0.7;

/**
 * Chunk step: each card is pushed out of the chunker's front slot lying flat, then lifts, turns
 * upright and arcs up to its place on the wall, one after another, like pages from a press.
 */
function Eject(props: { i: number; to: V3; scale?: number; children: ReactNode; from?: V3; delay?: number }) {
  const { i, to, scale = 1, children } = props;
  const ref = useRef<THREE.Group>(null);
  const clock = useStepClock();
  const slot: V3 = [ST.chunk, 0.6, 0.6];
  useFrame((state, dt) => {
    const g = ref.current;
    if (!g) return;
    const t = state.clock.elapsedTime - clock.start.current - EJECT_START - i * EJECT_GAP;
    if (clock.reduced || t > 1.3) {
      // settled: follow hover scaling smoothly
      g.position.set(...to);
      g.rotation.set(0, 0, 0);
      const k = 1 - Math.exp(-10 * Math.min(dt, 0.5));
      g.scale.setScalar(Math.max(1e-4, g.scale.x + (scale - g.scale.x) * k));
      return;
    }
    if (t < 0) {
      g.scale.setScalar(1e-4);
      g.position.set(...slot);
      return;
    }
    if (t < 0.3) {
      // slide out of the slot, flat
      const q = easeOut(t / 0.3);
      g.position.set(slot[0], slot[1], slot[2] + q * 0.7);
      g.rotation.set(-Math.PI / 2, 0, 0);
      g.scale.set(0.9, 0.9 * (0.2 + 0.8 * q), 0.9);
      return;
    }
    // lift and arc up to the wall, turning upright
    const q = easeInOut((t - 0.3) / 1.0);
    const a: V3 = [slot[0], slot[1], slot[2] + 0.7];
    g.position.set(a[0] + (to[0] - a[0]) * q, a[1] + (to[1] - a[1]) * q + Math.sin(q * Math.PI) * 0.6, a[2] + (to[2] - a[2]) * q);
    g.rotation.set(-Math.PI / 2 * (1 - q), Math.sin(q * Math.PI) * 0.25 * (i % 2 ? 1 : -1), 0);
    g.scale.setScalar(0.9 + 0.1 * q);
  });
  return (
    <group ref={ref} scale={1e-4}>
      {children}
    </group>
  );
}

/** Embed step timing: seconds between cards, when the first goes in, and when a card lands on the wall. */
const PASS_GAP = 0.16;
const PASS_START = 0.5;
const PASS_LAND = 2.1;

/**
 * Embed step: each chunk card leaves the chunker's wall, drops into the top of the embedding
 * model, and comes back out of its front slot as a vector card that arcs up to its place, where
 * its bars (the real first 12 numbers) grow. One card after another.
 */
function EmbedPass(props: { i: number; to: V3; scale?: number; children: ReactNode; from?: V3; delay?: number }) {
  const { i, to, scale = 1, children, from = [ST.chunk, 2.5, 1.6] } = props;
  const ref = useRef<THREE.Group>(null);
  const clock = useStepClock();
  const top: V3 = [ST.embed, 2.35, 0];
  const slot: V3 = [ST.embed, 0.66, 0.6];
  useFrame((state, dt) => {
    const g = ref.current;
    if (!g) return;
    const t = state.clock.elapsedTime - clock.start.current - PASS_START - i * PASS_GAP;
    if (clock.reduced || t > PASS_LAND) {
      g.position.set(...to);
      g.rotation.set(0, 0, 0);
      const k = 1 - Math.exp(-10 * Math.min(dt, 0.5));
      g.scale.setScalar(Math.max(1e-4, g.scale.x + (scale - g.scale.x) * k));
      return;
    }
    if (t < 0) {
      // waiting on the chunk wall
      g.position.set(...from);
      g.rotation.set(0, 0, 0);
      g.scale.setScalar(1);
      return;
    }
    if (t < 0.6) {
      // arc over and drop into the top of the model, tipping flat and shrinking
      const q = easeInOut(t / 0.6);
      g.position.set(from[0] + (top[0] - from[0]) * q, from[1] + (top[1] - from[1]) * q + Math.sin(q * Math.PI) * 0.8, from[2] + (top[2] - from[2]) * q);
      g.rotation.set(-Math.PI / 2 * q, 0, 0);
      g.scale.setScalar(1 - 0.45 * q);
      return;
    }
    if (t < 0.85) {
      // sink inside
      const q = (t - 0.6) / 0.25;
      g.position.set(top[0], top[1] - q * 0.8, top[2]);
      g.scale.setScalar(Math.max(1e-4, 0.55 * (1 - q)));
      return;
    }
    if (t < 1.15) {
      // pushed out of the front slot, flat
      const q = easeOut((t - 0.85) / 0.3);
      g.position.set(slot[0], slot[1], slot[2] + q * 0.7);
      g.rotation.set(-Math.PI / 2, 0, 0);
      g.scale.set(0.9, 0.9 * (0.2 + 0.8 * q), 0.9);
      return;
    }
    // lift and arc up to the vector wall, turning upright
    const q = easeInOut((t - 1.15) / (PASS_LAND - 1.15));
    const a: V3 = [slot[0], slot[1], slot[2] + 0.7];
    g.position.set(a[0] + (to[0] - a[0]) * q, a[1] + (to[1] - a[1]) * q + Math.sin(q * Math.PI) * 0.6, a[2] + (to[2] - a[2]) * q);
    g.rotation.set(-Math.PI / 2 * (1 - q), Math.sin(q * Math.PI) * 0.25 * (i % 2 ? 1 : -1), 0);
    g.scale.setScalar(0.9 + 0.1 * q);
  });
  return <group ref={ref}>{children}</group>;
}

/** A live readout in front of the embedding model: chunks embedded so far and how many numbers that is. */
function EmbedCounter({ step, n, dims, model }: { step: number; n: number; dims: number; model: string }) {
  const clock = useStepClock();
  const c = useRef<HTMLElement>(null);
  const nums = useRef<HTMLElement>(null);
  const bar = useRef<HTMLElement>(null);
  const shown = Math.min(n, MAX_TILES);
  useFrame((state) => {
    if (step !== 3) return;
    const t = state.clock.elapsedTime - clock.start.current - PASS_START - 1.15;
    const k = clock.reduced ? n : Math.max(0, Math.min(n, Math.floor(t / PASS_GAP) + 1));
    const done = k >= shown ? n : k;
    if (c.current) c.current.textContent = String(done);
    if (nums.current) nums.current.textContent = (done * dims).toLocaleString();
    if (bar.current) bar.current.style.width = `${n ? (done / n) * 100 : 0}%`;
  });
  return (
    <H position={[ST.embed, 0.12, 1.85]} center distanceFactor={8} zIndexRange={[12, 0]} pointerEvents="none">
      <div className="counter3d counter3d--vec" hidden={step !== 3 || !n}>
        <div>
          <b ref={c}>0</b> of {n} chunks embedded
        </div>
        <div className="counter3d__bar"><i ref={bar} /></div>
        <small>
          <b ref={nums}>0</b> numbers written · {dims} per chunk · {model}
        </small>
      </div>
    </H>
  );
}

/** A live readout in front of the chunker: how many chunks have been cut, and how many characters they hold. */
function ChunkCounter({ step, chunks, total }: { step: number; chunks: SimChunk[]; total: number }) {
  const clock = useStepClock();
  const n = useRef<HTMLElement>(null);
  const ch = useRef<HTMLElement>(null);
  const bar = useRef<HTMLElement>(null);
  const sums = useMemo(() => {
    let acc = 0;
    return chunks.map((c) => (acc += c.chars));
  }, [chunks]);
  const shown = Math.min(chunks.length, MAX_TILES);
  useFrame((state) => {
    if (step !== 2) return;
    const t = state.clock.elapsedTime - clock.start.current - EJECT_START;
    const k = clock.reduced ? chunks.length : Math.max(0, Math.min(chunks.length, Math.floor(t / EJECT_GAP) + 1));
    // past the cards on screen, count the rest quickly so the totals always end right
    const done = k >= shown ? chunks.length : k;
    const chars = done ? sums[done - 1] : 0;
    if (n.current) n.current.textContent = String(done);
    if (ch.current) ch.current.textContent = chars.toLocaleString();
    if (bar.current) bar.current.style.width = `${chunks.length ? (done / chunks.length) * 100 : 0}%`;
  });
  return (
    <H position={[ST.chunk, 0.12, 1.75]} center distanceFactor={8} zIndexRange={[12, 0]} pointerEvents="none">
      <div className="counter3d" hidden={step !== 2 || !chunks.length}>
        <div>
          <b ref={n}>0</b> of {chunks.length} chunks cut
        </div>
        <div className="counter3d__bar"><i ref={bar} /></div>
        <small>
          <b ref={ch}>0</b> characters · from {total.toLocaleString()} in the document (with overlap)
        </small>
      </div>
    </H>
  );
}

function grid(i: number, n: number, cx: number, cy: number, cz: number, gap = 0.5): V3 {
  const cols = Math.ceil(Math.sqrt(n * 1.6));
  const rows = Math.ceil(n / cols);
  return [cx + ((i % cols) - (cols - 1) / 2) * 0.72, cy + ((rows - 1) / 2 - Math.floor(i / cols)) * gap, cz];
}

const color = (h: number, l = 0.6) => new THREE.Color().setHSL(h / 360, 0.85, l);
/** Fixed colours for the other documents in the database, in order of appearance. */
export const DOC_COLORS = ["#0ea5e9", "#10b981", "#8b5cf6", "#f97316", "#ec4899", "#14b8a6"];
/** This document's points: one warm colour that reads well on the dark glass. */
export const MINE_COLOR = "#ef4444";
const KEPT_COLOR = "#f59e0b";

function Chunks({ step, doc, answer, onPick, picked, plot }: { step: number; doc?: SimDoc; answer?: SimAnswer; onPick?: (i: number) => void; picked?: number; plot: PlotMode }) {
  const [hover, setHover] = useState<number>();
  const pick = (i: number) => ({
    onClick: (e: { stopPropagation: () => void }) => {
      if (step < 2 || !onPick) return;
      e.stopPropagation();
      onPick(i);
    },
    onPointerOver: (e: { stopPropagation: () => void }) => {
      if (step < 2) return;
      e.stopPropagation();
      setHover(i);
      document.body.style.cursor = "pointer";
    },
    onPointerOut: () => {
      setHover((h) => (h === i ? undefined : h));
      document.body.style.cursor = "";
    },
  });
  const points = doc?.points ?? [];
  const space = useSpace(points, plot);
  const docId = doc?.documentId;
  const byChunk = useMemo(() => new Map(points.filter((p) => p.document_id === docId).map((p) => [p.chunk_index, p])), [points, docId]);
  const byId = useMemo(() => new Map(points.map((p) => [p.id, p])), [points]);
  const tiles = (doc?.chunks ?? []).slice(0, MAX_TILES);
  const tileIds = new Set(tiles.map((c) => byChunk.get(c.index)?.id));
  const dots = points.filter((p) => !tileIds.has(p.id)).slice(0, MAX_DOTS);

  const showHits = step >= 7 && step <= 8;
  const hits = answer?.hits ?? [];
  const hitState = new Map(showHits ? hits.map((h) => [h.id, h.kept ? "kept" : "dropped"] as const) : []);
  const samples = doc?.embed?.samples;
  const docNames = useMemo(() => [...new Set(points.filter((p) => p.document_id !== docId).map((p) => p.document))], [points, docId]);
  const docColor = (p: MapPoint) => DOC_COLORS[Math.max(0, docNames.indexOf(p.document)) % DOC_COLORS.length];
  const rows = Math.ceil(tiles.length / Math.ceil(Math.sqrt(tiles.length * 1.6)));
  const clock = useStepClock();
  const Wrap = step === 2 ? Eject : step === 3 ? EmbedPass : Mover;

  return (
    <group>
      {tiles.map((c, i) => {
        const pt = byChunk.get(c.index);
        const hs = pt ? hitState.get(pt.id) : undefined;
        let p: V3;
        if (step < 2) p = [ST.chunk, 1.2, 0.8];
        else if (step === 2) p = grid(i, tiles.length, ST.chunk, 2.4 + rows * 0.25, 1.6);
        else if (step === 3) p = grid(i, tiles.length, ST.embed, 2.5 + rows * 0.45, 1.7, 0.92);
        else p = pt ? space.pos(pt) : [DB.x, DB.y, 0];
        const hue = pt ? space.hue(pt) : 170;
        const dim = showHits && !hs;
        return (
          <Wrap
            key={`${docId}-${c.index}-${step === 2 ? "eject" : step === 3 ? "embed" : "move"}`}
            i={i}
            from={step === 3 ? grid(i, tiles.length, ST.chunk, 2.4 + rows * 0.25, 1.6) : step === 4 ? grid(i, tiles.length, ST.embed, 2.5 + rows * 0.45, 1.7, 0.92) : [ST.chunk, 1.2, 0.8]}
            to={p}
            scale={step < 2 ? 0 : (hs === "kept" ? 1.3 : 1) * (hover === i || picked === i ? 1.35 : 1)}
            delay={step >= 3 && step <= 4 ? 0.3 + i * 0.04 : 0}
          >
            {step < 4 ? (
              <group>
                <RoundedBox args={[0.62, 0.42, 0.08]} radius={0.04} smoothness={2} castShadow {...pick(i)}>
                  <meshStandardMaterial color="#ffffff" roughness={0.6} emissive="#6366f1" emissiveIntensity={hover === i || picked === i ? 0.12 : 0} />
                </RoundedBox>
                {/* a colour stripe on the left edge, and the real text on the face */}
                <mesh position={[-0.295, 0, 0.042]}>
                  <planeGeometry args={[0.03, 0.4]} />
                  <meshBasicMaterial color={color(hue, 0.55)} />
                </mesh>
                <H position={[0.012, 0, 0.042]} transform distanceFactor={1.85} zIndexRange={[6, 0]} pointerEvents="none">
                  {step === 3 ? (
                    <div className="card3d card3d--vec">
                      <b>#{c.index}<span>{doc?.embed?.dims ?? 768} dims</span></b>
                      <p>[{(samples?.[i] ?? []).slice(0, 4).map((v) => v.toFixed(3)).join(", ")}, …]</p>
                    </div>
                  ) : (
                    <div className="card3d">
                      <b>#{c.index}<span>{c.chars} chars</span></b>
                      <p>{c.text.replace(/\s+/g, " ").slice(0, 70)}</p>
                    </div>
                  )}
                </H>
                {step === 3 && <Bars at={clock.reduced ? 0 : PASS_START + i * PASS_GAP + PASS_LAND} values={samples?.[i] ?? []} hue={hue} />}
              </group>
            ) : (
              <mesh castShadow {...pick(i)}>
                <sphereGeometry args={[0.09, 18, 14]} />
                <meshStandardMaterial
                  color={hs === "kept" ? KEPT_COLOR : hs === "dropped" ? "#9ca3af" : MINE_COLOR}
                  emissive={hs === "kept" ? KEPT_COLOR : hs === "dropped" ? "#000000" : MINE_COLOR}
                  emissiveIntensity={hs === "kept" ? 0.5 : hs === "dropped" ? 0 : 0.15}
                  transparent
                  opacity={dim ? 0.25 : 1}
                />
              </mesh>
            )}
          </Wrap>
        );
      })}
      <Dots dots={dots} space={space} visible={step >= 4} hitState={hitState} dim={showHits} docColor={docColor} />
      <PlotLines points={points} space={space} plot={plot} visible={step >= 4} colorOf={(p) => (p.document_id === docId ? MINE_COLOR : docColor(p))} />
      <H position={hover != null && tiles[hover] ? (step >= 4 && byChunk.get(tiles[hover].index) ? space.pos(byChunk.get(tiles[hover].index)!) : (step === 3 ? grid(hover, tiles.length, ST.embed, 2.5 + rows * 0.45, 1.7, 0.92) : grid(hover, tiles.length, ST.chunk, 2.4 + rows * 0.25, 1.6))) : [0, -50, 0]} center distanceFactor={7} zIndexRange={[30, 20]} pointerEvents="none" style={{ transform: "translate3d(-50%, calc(-100% - 18px), 0)" }}>
        <div className="tip3d" hidden={hover == null}>
          {hover != null && tiles[hover] && (
            <>
              <b>Chunk #{tiles[hover].index}</b> · {tiles[hover].chars} chars · click to open
              <span>{tiles[hover].text.slice(0, 90)}…</span>
            </>
          )}
        </div>
      </H>
      <ChunkCounter step={step} chunks={doc?.chunks ?? []} total={doc?.chars ?? 0} />
      <EmbedCounter step={step} n={doc?.chunks.length ?? 0} dims={doc?.embed?.dims ?? 768} model={doc?.embed?.model ?? "nomic-embed-text"} />
      {step === 4 && <LandingRings tiles={tiles.map((c) => byChunk.get(c.index)).filter((p): p is MapPoint => !!p).map((p) => space.pos(p))} />}
      {showHits && answer?.query && (
        <Beams q={space.pos(answer.query)} hits={hits.map((h) => ({ kept: h.kept, at: byId.get(h.id) ? space.pos(byId.get(h.id)!) : null }))} />
      )}
      {step === 7 && answer?.query && <Radar at={space.pos(answer.query)} />}
      <QueryPoint at={answer?.query ? space.pos(answer.query) : [DB.x, DB.y, 0]} on={step >= 7 && !!answer?.query} />
    </group>
  );
}

/**
 * Lines that make the chart readable. 3D scatter: a thin line drops each point to the floor, so
 * depth can be judged. Neighbour graph: each point is linked to its 3 nearest neighbours (measured
 * in the plotted space), coloured by document; links between documents are grey.
 */
function PlotLines(props: { points: MapPoint[]; space: ReturnType<typeof useSpace>; plot: PlotMode; visible: boolean; colorOf: (p: MapPoint) => string }) {
  const { points, space, plot, visible, colorOf } = props;
  const mat = useRef<THREE.LineBasicMaterial>(null);
  const clock = useStepClock();
  const colorRef = useRef(colorOf);
  colorRef.current = colorOf;
  const geo = useMemo(() => {
    const pts = points.slice(0, MAX_DOTS + MAX_TILES);
    const pos = pts.map((p) => space.pos(p));
    const verts: number[] = [];
    const cols: number[] = [];
    const push = (a: V3, b: V3, c: THREE.Color) => {
      verts.push(...a, ...b);
      cols.push(c.r, c.g, c.b, c.r, c.g, c.b);
    };
    const grey = new THREE.Color("#94a3b8");
    if (plot === "3d") {
      const floor = DB.y - (DB.r + 0.2);
      pos.forEach((a) => push(a, [a[0], floor, a[2]], grey));
    } else if (plot === "graph") {
      const seen = new Set<string>();
      pos.forEach((a, i) => {
        const near = pos
          .map((b, j) => ({ j, d: (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2 }))
          .filter((x) => x.j !== i)
          .sort((x, y) => x.d - y.d)
          .slice(0, 3);
        for (const { j } of near) {
          const key = i < j ? `${i}-${j}` : `${j}-${i}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const same = pts[i].document_id === pts[j].document_id;
          push(a, pos[j], same ? new THREE.Color(colorRef.current(pts[i])) : grey);
        }
      });
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(cols, 3));
    return g;
  }, [points, space, plot]);
  useEffect(() => () => geo.dispose(), [geo]);
  useFrame((state) => {
    if (!mat.current) return;
    const t = state.clock.elapsedTime - clock.start.current;
    const target = plot === "graph" ? 0.6 : 0.45;
    mat.current.opacity = !visible ? 0 : clock.reduced ? target : target * clamp01((t - 1.2) / 0.8);
  });
  return (
    <lineSegments geometry={geo} visible={visible && plot !== "2d"}>
      <lineBasicMaterial ref={mat} vertexColors transparent depthWrite={false} />
    </lineSegments>
  );
}

/** The real first 12 numbers of a chunk's vector, growing out of the card one after another. */
function Bars({ at, values, hue }: { at: number; values: number[]; hue: number }) {
  const refs = useRef<(THREE.Mesh | null)[]>([]);
  const clock = useStepClock();
  useFrame((state) => {
    const t = state.clock.elapsedTime - clock.start.current;
    refs.current.forEach((m, j) => {
      if (!m) return;
      const p = clock.reduced ? 1 : clamp01((t - at - j * 0.03) / 0.35);
      const max = Math.max(1e-6, ...values.slice(0, 12).map(Math.abs));
      const h = Math.max(0.03, (Math.abs(values[j] ?? 0) / max) * 0.42) * easeBack(p);
      m.scale.y = Math.max(0.001, h);
      m.position.y = 0.21 + m.scale.y / 2;
    });
  });
  return (
    <group>
      {values.slice(0, 12).map((v, j) => (
        <mesh key={j} ref={(m) => void (refs.current[j] = m)} position={[-0.27 + j * 0.049, 0.22, 0]}>
          <boxGeometry args={[0.034, 1, 0.034]} />
          <meshStandardMaterial color={v < 0 ? "#0f172a" : color(hue, 0.45)} />
        </mesh>
      ))}
    </group>
  );
}

function Dots(props: { dots: MapPoint[]; space: ReturnType<typeof useSpace>; visible: boolean; hitState: Map<number, "kept" | "dropped">; dim: boolean; docColor: (p: MapPoint) => string }) {
  const { dots, space, visible, hitState, dim, docColor } = props;
  const ref = useRef<THREE.InstancedMesh>(null);
  const clock = useStepClock();
  const m4 = useMemo(() => new THREE.Matrix4(), []);
  useEffect(() => {
    const mesh = ref.current;
    if (!mesh) return;
    dots.forEach((d, i) => {
      const hs = hitState.get(d.id);
      const c = new THREE.Color(hs === "kept" ? KEPT_COLOR : hs === "dropped" ? "#9ca3af" : docColor(d));
      if (dim && !hs) c.lerp(new THREE.Color("#e2e8f0"), 0.6);
      mesh.setColorAt(i, c);
    });
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }, [dots, hitState, dim, space, docColor]);
  const cur = useRef<V3[]>([]);
  useFrame((state, dt) => {
    const mesh = ref.current;
    if (!mesh) return;
    const t = state.clock.elapsedTime - clock.start.current;
    const k = Math.min(dt, 0.5);
    dots.forEach((d, i) => {
      const goal = space.pos(d);
      const c = (cur.current[i] ??= [...goal] as V3);
      for (let a = 0; a < 3; a++) c[a] = clock.reduced ? goal[a] : THREE.MathUtils.damp(c[a], goal[a], 6, k);
      const [x, y, z] = c;
      const p = !visible ? 0 : clock.reduced ? 1 : clamp01((t - 0.4 - (i % 60) * 0.012) / 0.5);
      const s = (hitState.get(d.id) === "kept" ? 1.8 : 1) * easeBack(p);
      m4.makeScale(Math.max(s, 1e-4), Math.max(s, 1e-4), Math.max(s, 1e-4)).setPosition(x, y, z);
      mesh.setMatrixAt(i, m4);
    });
    mesh.instanceMatrix.needsUpdate = true;
  });
  return (
    <instancedMesh key={dots.length} ref={ref} args={[undefined, undefined, Math.max(1, dots.length)]}>
      <sphereGeometry args={[0.075, 16, 12]} />
      <meshStandardMaterial roughness={0.35} metalness={0.05} />
    </instancedMesh>
  );
}

/** Each stored point lands with an expanding ring. */
function LandingRings({ tiles }: { tiles: V3[] }) {
  const refs = useRef<(THREE.Mesh | null)[]>([]);
  const clock = useStepClock();
  useFrame((state) => {
    const t = state.clock.elapsedTime - clock.start.current;
    refs.current.forEach((m, i) => {
      if (!m) return;
      const p = clamp01((t - 1.1 - i * 0.04) / 0.7);
      m.visible = !clock.reduced && p > 0 && p < 1;
      m.scale.setScalar(0.1 + p * 0.5);
      (m.material as THREE.MeshBasicMaterial).opacity = 1 - p;
      m.lookAt(state.camera.position);
    });
  });
  return (
    <group>
      {tiles.map((p, i) => (
        <mesh key={i} ref={(m) => void (refs.current[i] = m)} position={p} visible={false}>
          <ringGeometry args={[0.8, 1, 24]} />
          <meshBasicMaterial color="#ffffff" transparent side={THREE.DoubleSide} depthWrite={false} />
        </mesh>
      ))}
    </group>
  );
}

/** Lines from the question to its nearest chunks, drawn one after another. */
function Beams({ q, hits }: { q: V3; hits: { kept: boolean; at: V3 | null }[] }) {
  return (
    <group>
      {hits.map((h, i) => (h.at ? <Beam key={i} a={q} b={h.at} kept={h.kept} delay={0.5 + i * 0.25} /> : null))}
    </group>
  );
}

function Beam({ a, b, kept, delay }: { a: V3; b: V3; kept: boolean; delay: number }) {
  const ref = useRef<{ geometry: { setPositions: (p: number[]) => void } } | null>(null);
  const clock = useStepClock();
  useFrame((state) => {
    const l = ref.current;
    if (!l) return;
    const p = clock.reduced ? 1 : easeOut(clamp01((state.clock.elapsedTime - clock.start.current - delay) / 0.6));
    const e = [a[0] + (b[0] - a[0]) * p, a[1] + (b[1] - a[1]) * p, a[2] + (b[2] - a[2]) * p];
    l.geometry.setPositions([...a, ...(p < 0.001 ? a.map((v) => v + 1e-4) : e)]);
  });
  return <Line ref={ref as never} points={[a, b]} color={kept ? "#ffb300" : "#7b8190"} lineWidth={kept ? 4 : 2} dashed={!kept} dashSize={0.12} gapSize={0.08} />;
}

function Radar({ at }: { at: V3 }) {
  const refs = useRef<(THREE.Mesh | null)[]>([]);
  const clock = useStepClock();
  useFrame((state) => {
    const t = state.clock.elapsedTime - clock.start.current - 0.6;
    refs.current.forEach((m, i) => {
      if (!m) return;
      const p = ((t - i * 0.9) % 1.8) / 1.8;
      m.visible = !clock.reduced && t - i * 0.9 > 0;
      m.scale.setScalar(0.1 + p * 3);
      (m.material as THREE.MeshBasicMaterial).opacity = 0.8 * (1 - p);
      m.lookAt(state.camera.position);
    });
  });
  return (
    <group position={at}>
      {[0, 1].map((i) => (
        <mesh key={i} ref={(m) => void (refs.current[i] = m)} visible={false}>
          <ringGeometry args={[0.46, 0.5, 48]} />
          <meshBasicMaterial color="#ff4b55" transparent side={THREE.DoubleSide} depthWrite={false} />
        </mesh>
      ))}
    </group>
  );
}

function QueryPoint({ at, on }: { at: V3; on: boolean }) {
  const ref = useRef<THREE.Mesh>(null);
  useFrame((state) => {
    if (ref.current) ref.current.scale.setScalar(1 + Math.sin(state.clock.elapsedTime * 5) * 0.12);
  });
  return (
    <group position={at} visible={on}>
      <mesh ref={ref}>
        <sphereGeometry args={[0.16, 20, 16]} />
        <meshStandardMaterial color="#ff4b55" emissive="#ff4b55" emissiveIntensity={0.7} />
      </mesh>
      <H center distanceFactor={9} position={[0, 0.38, 0]} zIndexRange={[10, 0]} pointerEvents="none">
        <div className="qtag3d" hidden={!on}>Q</div>
      </H>
    </group>
  );
}

/* ------------------------------------------------------------------ question -- */

function Question({ step, answer }: { step: number; doc?: SimDoc; answer?: SimAnswer }) {
  const on = !!answer && step >= 5 && step <= 6;
  const to: V3 = step === 6 ? [ST.embed, 2.4, 1.4] : [ST.answer - 1.6, 3.2, 1.5];
  return (
    <Mover from={to} to={to} scale={on ? 1 : 0} speed={2.2} delay={step === 6 ? 0.3 : 0}>
      <mesh castShadow>
        <sphereGeometry args={[0.22, 20, 16]} />
        <meshStandardMaterial color={step === 6 ? "#4f46e5" : "#0ea5e9"} emissive={step === 6 ? "#4f46e5" : "#0ea5e9"} emissiveIntensity={0.35} />
      </mesh>
      <H center distanceFactor={9} position={[0, 0.6, 0]} zIndexRange={[10, 0]} pointerEvents="none">
        <div className={`qbubble3d ${step === 6 ? "is-vec" : ""}`} hidden={!on} key={step}>{answer?.question}</div>
      </H>
    </Mover>
  );
}

/* ------------------------------------------------------------------ prompt board -- */

/** Prompt step timing: when each piece reaches the board (seconds after the step starts). */
const FEED_START = 0.4;
const FEED_GAP = 0.45;
const FEED_FLY = 0.9;
const feedLands = (k: number) => FEED_START + k * FEED_GAP + FEED_FLY;
/** Generate step: when the prompt has gone into the model and tokens start coming out. */
export const GEN_START = 1.3;
/** How long one token takes to travel from the model to the phone. */
export const TOKEN_FLY = 0.9;
/** The answer split the way it is streamed: one chip per word, in order. */
export const answerWords = (text: string) => text.split(/\s+/).filter(Boolean);
/** Seconds between tokens: steady for short answers, faster for long ones so it ends in ~5 s. */
export const tokenGap = (n: number) => Math.min(0.24, Math.max(0.08, 4 / Math.max(1, n)));
/** How many answer words have reached the phone, t seconds after the Generate step started. */
export const wordsArrived = (t: number, n: number) => Math.max(0, Math.min(n, Math.floor((t - GEN_START - TOKEN_FLY) / tokenGap(n)) + 1));

/** Approximate prompt size: the real count once the model reports it, otherwise ~4 characters a token. */
const promptTokens = (a?: SimAnswer) => a?.stats?.prompt_tokens ?? (a?.promptChars ? Math.round(a.promptChars / 4) : undefined);

/**
 * The prompt, on a display: a dark frame on a single stand. On the prompt step the rules appear,
 * then each chosen chunk flies over from the vector database and slots in, then the question
 * arrives from the phone; each section appears on the screen as its card lands.
 */
function PromptBoard({ step, answer }: { step: number; answer?: SimAnswer }) {
  const kept = (answer?.hits ?? []).filter((h) => h.kept);
  const on = !!answer && step >= 8;
  const anim = step === 8;
  const tokens = promptTokens(answer);
  const at = (k: number) => (anim ? `${feedLands(k).toFixed(2)}s` : "0s");
  return (
    <group position={[ST.prompt, 0, -0.2]}>
      {/* stand */}
      <mesh position={[0, 0.03, 0]} receiveShadow castShadow>
        <cylinderGeometry args={[0.6, 0.65, 0.06, 40]} />
        <meshStandardMaterial color="#cbd5e1" roughness={0.5} metalness={0.2} />
      </mesh>
      <mesh position={[0, 0.72, -0.05]} castShadow>
        <boxGeometry args={[0.14, 1.38, 0.1]} />
        <meshStandardMaterial color="#94a3b8" roughness={0.4} metalness={0.4} />
      </mesh>
      {/* display */}
      <RoundedBox args={[2.95, 2.62, 0.12]} radius={0.07} smoothness={3} position={[0, 2.65, 0]} castShadow receiveShadow>
        <meshStandardMaterial color="#1e293b" roughness={0.35} metalness={0.2} />
      </RoundedBox>
      <mesh position={[0, 2.65, 0.062]}>
        <planeGeometry args={[2.78, 2.45]} />
        <meshBasicMaterial color="#ffffff" toneMapped={false} />
      </mesh>
      <H position={[0, 2.65, 0.07]} transform distanceFactor={3.2} zIndexRange={[5, 0]} pointerEvents="none">
        <div className={`board3d ${on ? "is-on" : ""}`}>
          <div className="board3d__title">
            <span>PROMPT</span>
            {on && tokens != null && <em style={{ ["--d" as string]: at(kept.length + 1) }}>≈ {tokens.toLocaleString()} tokens</em>}
          </div>
          {on ? (
            <>
              <div className="pcard pcard--rules" style={{ ["--d" as string]: anim ? `${FEED_START}s` : "0s" }}>
                <b>System:</b> answer only from the context · cite [n] · say "I don't know" if it isn't there
              </div>
              {(kept.length ? kept : [null]).map((h, i) => (
                <div key={i} className="pcard" style={{ ["--d" as string]: at(i) }}>
                  {h ? (
                    <>
                      <b>[{i + 1}]</b> <i>#{h.chunk_index} · {h.score.toFixed(2)}</i> {h.content.slice(0, 80)}…
                    </>
                  ) : (
                    <>
                      <b>Context:</b> (no relevant context was found)
                    </>
                  )}
                </div>
              ))}
              <div className="pcard pcard--q" style={{ ["--d" as string]: at(Math.max(1, kept.length)) }}>
                <b>Question:</b> {answer?.question}
              </div>
            </>
          ) : (
            <div className="board3d__empty">Waiting for the chosen chunks…</div>
          )}
        </div>
      </H>
    </group>
  );
}

/**
 * Prompt step: small cards carry each chosen chunk from the vector database to the display,
 * then one carries the question over from the phone. Each card shrinks away as it lands.
 */
function PromptFeed({ step, answer }: { step: number; answer?: SimAnswer }) {
  const kept = (answer?.hits ?? []).filter((h) => h.kept);
  const items = [
    ...(kept.length ? kept : [null]).map((h, i) => ({ label: h ? `[${i + 1}] #${h.chunk_index} · ${h.score.toFixed(2)}` : "no context", from: [DB.x + 0.4, DB.y + 0.4, 0.4] as V3, q: false })),
    { label: "Question", from: [ST.answer - 0.4, 2.6, 0.4] as V3, q: true },
  ];
  const refs = useRef<(THREE.Group | null)[]>([]);
  const spans = useRef<(HTMLSpanElement | null)[]>([]);
  const clock = useStepClock();
  const on = step === 8 && !!answer;
  useFrame((state) => {
    const t = state.clock.elapsedTime - clock.start.current;
    refs.current.forEach((g, k) => {
      if (!g) return;
      const it = items[k];
      const p = it ? clamp01((t - FEED_START - k * FEED_GAP) / FEED_FLY) : 0;
      const show = on && !!it && !clock.reduced && p > 0 && p < 1;
      g.visible = show;
      const sp = spans.current[k];
      if (sp) sp.style.visibility = show ? "visible" : "hidden";
      if (!show || !it) return;
      const to: V3 = [ST.prompt + (it.q ? 0.4 : -0.2), 2.95 - (it.q ? 0.9 : k * 0.35), 0.1];
      const q = easeInOut(p);
      g.position.set(it.from[0] + (to[0] - it.from[0]) * q, it.from[1] + (to[1] - it.from[1]) * q + Math.sin(q * Math.PI) * 1.1, it.from[2] + (to[2] - it.from[2]) * q);
      g.rotation.set(0, Math.sin(q * Math.PI) * 0.4 * (it.q ? -1 : 1), 0);
      g.scale.setScalar(p > 0.85 ? (1 - p) / 0.15 : 1);
    });
  });
  return (
    <group>
      {Array.from({ length: 6 }, (_, k) => (
        <group key={k} ref={(g) => void (refs.current[k] = g)} visible={false}>
          <RoundedBox args={[0.7, 0.34, 0.05]} radius={0.03} smoothness={2} castShadow>
            <meshStandardMaterial color="#ffffff" roughness={0.6} />
          </RoundedBox>
          <mesh position={[-0.335, 0, 0.027]}>
            <planeGeometry args={[0.03, 0.32]} />
            <meshBasicMaterial color={items[k]?.q ? "#4f46e5" : "#d97706"} />
          </mesh>
          <H position={[0, 0, 0.03]} transform distanceFactor={1.9} zIndexRange={[8, 0]} pointerEvents="none">
            <span ref={(el) => void (spans.current[k] = el)} className={`feed3d ${items[k]?.q ? "is-q" : ""}`} style={{ visibility: "hidden" }}>
              {items[k]?.label}
            </span>
          </H>
        </group>
      ))}
    </group>
  );
}

/**
 * Generate step: the prompt leaves the display as one sheet and drops into the model; while it
 * generates, a readout counts tokens in step with the chips reaching the phone.
 */
function Generate({ step, answer }: { step: number; answer?: SimAnswer }) {
  const clock = useStepClock();
  const sheet = useRef<THREE.Group>(null);
  const count = useRef<HTMLElement>(null);
  const bar = useRef<HTMLElement>(null);
  const on = step === 9 && !!answer;
  const total = answer?.stats?.output_tokens ?? (answer?.answer ?? answer?.tokens ?? "").split(/\s+/).filter(Boolean).length;
  const rate = answer?.stats?.tokens_per_sec ?? 30;
  const words = answerWords(answer?.answer ?? answer?.tokens ?? "");
  const llmTop = 0.08 + 2.2;
  useFrame((state) => {
    const t = state.clock.elapsedTime - clock.start.current;
    const g = sheet.current;
    if (g) {
      const p = clamp01((t - 0.2) / 1.0);
      g.visible = on && !clock.reduced && p > 0 && p < 1;
      const a: V3 = [ST.prompt, 2.65, 0.2];
      const b: V3 = [ST.llm, llmTop - 0.1, 0];
      const q = easeInOut(p);
      g.position.set(a[0] + (b[0] - a[0]) * q, a[1] + (b[1] - a[1]) * q + Math.sin(q * Math.PI) * 1.2, a[2] + (b[2] - a[2]) * q);
      g.rotation.set(-Math.PI / 2 * q, 0, 0);
      g.scale.setScalar(1 - 0.6 * q);
    }
    const nw = words.length;
    const n = clock.reduced || !nw ? total : Math.round((wordsArrived(t, nw) / nw) * total);
    if (count.current) count.current.textContent = String(n);
    if (bar.current) bar.current.style.width = `${total ? (n / total) * 100 : 0}%`;
  });
  return (
    <group>
      <group ref={sheet} visible={false}>
        <RoundedBox args={[1.5, 1.3, 0.04]} radius={0.04} smoothness={2} castShadow>
          <meshStandardMaterial color="#ffffff" roughness={0.6} />
        </RoundedBox>
        {[0.4, 0.2, 0, -0.2, -0.4].map((y, i) => (
          <mesh key={y} position={[-0.05, y, 0.025]}>
            <planeGeometry args={[i === 4 ? 0.8 : 1.2, 0.06]} />
            <meshBasicMaterial color={i === 0 ? "#7c3aed" : i === 4 ? "#4f46e5" : "#d97706"} transparent opacity={0.55} />
          </mesh>
        ))}
      </group>
      <H position={[ST.llm, 0.12, 1.85]} center distanceFactor={8} zIndexRange={[12, 0]} pointerEvents="none">
        <div className="counter3d counter3d--gen" hidden={!on}>
          <div>
            <b ref={count}>0</b> of {total} tokens generated
          </div>
          <div className="counter3d__bar"><i ref={bar} /></div>
          <small>
            {answer?.stats?.model ?? "llama3.2:3b"} · {Math.round(rate)} tokens/s
            {promptTokens(answer) != null && <> · read ≈ {promptTokens(answer)!.toLocaleString()} prompt tokens</>}
          </small>
        </div>
      </H>
    </group>
  );
}

/* ------------------------------------------------------------------ streams -- */

function streamWords(text: string, n: number): string[] {
  return (text.replace(/[#*_`>]|\[\d+\]/g, " ").match(/\S+/g) ?? []).slice(0, n).map((w) => w.slice(0, 14));
}

/**
 * Generate step: the answer leaves the model one token at a time, in order, along a single
 * guide line to the phone. Chips are evenly spaced so they never pile up, and each one fades
 * into the screen as the phone's reply grows by that word.
 */
function TokenStream({ words }: { words: string[] }) {
  const MAX = 48;
  const list = words.slice(0, MAX);
  const gap = tokenGap(words.length);
  const clock = useStepClock();
  const curve = useMemo(
    () => new THREE.QuadraticBezierCurve3(new THREE.Vector3(ST.llm + 1.2, 1.55, 0.5), new THREE.Vector3((ST.llm + ST.answer) / 2, 3.3, 0.7), new THREE.Vector3(ST.answer - 0.9, 2.95, 0.25)),
    [],
  );
  const pts = useMemo(() => curve.getPoints(40).map((v) => [v.x, v.y, v.z] as V3), [curve]);
  const refs = useRef<(THREE.Group | null)[]>([]);
  const spans = useRef<(HTMLSpanElement | null)[]>([]);
  const lineMat = useRef<THREE.Material | null>(null);
  const v = useMemo(() => new THREE.Vector3(), []);
  useFrame((state) => {
    const t = state.clock.elapsedTime - clock.start.current - GEN_START;
    const allDone = t > (list.length - 1) * gap + TOKEN_FLY + 0.6;
    if (lineMat.current) (lineMat.current as THREE.Material & { opacity: number }).opacity = t < 0 ? 0 : allDone ? Math.max(0, 0.35 - (t - (list.length - 1) * gap - TOKEN_FLY - 0.6)) : Math.min(0.35, t * 0.7);
    refs.current.forEach((g, i) => {
      if (!g) return;
      const p = (t - i * gap) / TOKEN_FLY;
      const show = !clock.reduced && i < list.length && p > 0 && p < 1;
      g.visible = show;
      const sp = spans.current[i];
      if (sp) {
        sp.style.visibility = show ? "visible" : "hidden";
        sp.style.opacity = String(p > 0.85 ? (1 - p) / 0.15 : p < 0.1 ? p / 0.1 : 1);
      }
      if (!show) return;
      curve.getPoint(p, v);
      g.position.copy(v);
    });
  });
  return (
    <group>
      <Line ref={(l: unknown) => void (lineMat.current = (l as { material?: THREE.Material } | null)?.material ?? null)} points={pts} color="#6366f1" lineWidth={2} transparent opacity={0} dashed dashSize={0.15} gapSize={0.1} />
      {Array.from({ length: MAX }, (_, i) => (
        <group key={i} ref={(g) => void (refs.current[i] = g)} visible={false}>
          <H center distanceFactor={8.5} zIndexRange={[8, 0]} pointerEvents="none">
            <span ref={(el) => void (spans.current[i] = el)} className="tokenbit" style={{ visibility: "hidden" }}>
              {list[i]}
            </span>
          </H>
        </group>
      ))}
    </group>
  );
}

/** Words fly in arcs between two stations, one after another, on a loop. */
function Streams({ step, doc, answer }: { step: number; doc?: SimDoc; answer?: SimAnswer }) {
  if (step === 1) return <Shreds words={streamWords(doc?.text ?? "", 10)} />;
  if (step === 9) return <TokenStream words={answerWords(answer?.answer ?? answer?.tokens ?? "")} />;
  return <Flight words={[]} a={[0, -5, 0]} b={[0, -5, 0]} cls="textbit" />;
}

function Flight({ words, a, b, cls, start = 0.8 }: { words: string[]; a: V3; b: V3; cls: string; start?: number }) {
  const refs = useRef<(THREE.Group | null)[]>([]);
  const spans = useRef<(HTMLSpanElement | null)[]>([]);
  const clock = useStepClock();
  useFrame((state) => {
    const t = state.clock.elapsedTime - clock.start.current - start;
    refs.current.forEach((g, i) => {
      if (!g) return;
      const local = t - i * 0.28;
      const cycle = 2.4;
      const p = local < 0 ? -1 : (local % cycle) / cycle;
      g.visible = !clock.reduced && p >= 0 && i < words.length;
      const sp = spans.current[i];
      if (sp) sp.style.visibility = g.visible ? "visible" : "hidden";
      const e = easeOut(clamp01(p));
      g.position.set(a[0] + (b[0] - a[0]) * e, a[1] + (b[1] - a[1]) * e + Math.sin(e * Math.PI) * 1.4 + (i % 3) * 0.12, a[2] + (b[2] - a[2]) * e);
      g.scale.setScalar(p < 0.1 ? p * 10 : p > 0.9 ? (1 - p) * 10 : 1);
    });
  });
  return (
    <group>
      {Array.from({ length: 10 }, (_, i) => (
        <group key={i} ref={(g) => void (refs.current[i] = g)} visible={false}>
          <H center distanceFactor={8.5} zIndexRange={[8, 0]} pointerEvents="none">
            <span ref={(el) => void (spans.current[i] = el)} className={cls} style={{ visibility: "hidden" }}>
              {words[i]}
            </span>
          </H>
        </group>
      ))}
    </group>
  );
}

/**
 * The parser as a shredder: thin paper strips come out of the slot on its front, each carrying a
 * real word from the document, tumble forward and drift over to the chunker. Loops while you stay.
 */
function Shreds({ words }: { words: string[] }) {
  const N = 10;
  const refs = useRef<(THREE.Group | null)[]>([]);
  const strips = useRef<(THREE.Mesh | null)[]>([]);
  const spans = useRef<(HTMLSpanElement | null)[]>([]);
  const clock = useStepClock();
  const slot: V3 = [ST.parse, 0.62, 0.75];
  // the chunker's front slot: same height as the parser's (both blocks are 1.6 tall), on its face
  const mouth: V3 = [ST.chunk, 0.6, 0.72];
  useFrame((state) => {
    const t = state.clock.elapsedTime - clock.start.current - 1.5;
    refs.current.forEach((g, i) => {
      if (!g) return;
      const cycle = 3.4;
      const local = t - i * 0.32;
      const p = local < 0 ? -1 : (local % cycle) / cycle;
      const show = !clock.reduced && p >= 0 && i < words.length;
      g.visible = show;
      const sp = spans.current[i];
      // label every other strip, and only mid-flight, so the words never pile up on each other
      if (sp) sp.style.visibility = show && i % 2 === 0 && p > 0.26 && p < 0.66 ? "visible" : "hidden";
      if (!show) return;
      const off = ((i % 5) - 2) * 0.2; // strips leave side by side across the slot
      const lane = ((i % 5) - 2) * 0.12; // and go in side by side
      const strip = strips.current[i];
      const flat = Math.PI / 2; // strip lying along z, pointing into a slot
      let sc = 1;
      if (p < 0.18) {
        // pushed out of the parser's slot
        const q = p / 0.18;
        g.position.set(slot[0] + off, slot[1], slot[2] + q * 0.6);
        if (strip) strip.rotation.set(flat, 0, 0);
      } else if (p < 0.8) {
        // flutter across to just in front of the chunker's slot
        const q = easeOut((p - 0.18) / 0.62);
        const a: V3 = [slot[0] + off, slot[1], slot[2] + 0.6];
        const b: V3 = [mouth[0] + lane, mouth[1], mouth[2] + 0.75];
        g.position.set(a[0] + (b[0] - a[0]) * q, a[1] + (b[1] - a[1]) * q + Math.sin(q * Math.PI) * 1.3, a[2] + (b[2] - a[2]) * q);
        const wob = Math.sin(q * Math.PI);
        if (strip) strip.rotation.set(flat + Math.sin(local * 7 + i) * 0.6 * wob, Math.sin(local * 5 + i) * 0.5 * wob, 0);
      } else {
        // line up and slide into the chunker's slot
        const q = clamp01((p - 0.8) / 0.16);
        g.position.set(mouth[0] + lane, mouth[1], mouth[2] + 0.75 - q * 1.1);
        if (strip) strip.rotation.set(flat, 0, 0);
        sc = p > 0.96 ? 0.0001 : 1;
      }
      g.scale.setScalar(sc);
    });
  });
  return (
    <group>
      {Array.from({ length: N }, (_, i) => (
        <group key={i} ref={(g) => void (refs.current[i] = g)} visible={false}>
          <mesh ref={(m) => void (strips.current[i] = m)} castShadow>
            <boxGeometry args={[0.17, 0.7, 0.012]} />
            <meshStandardMaterial color="#fbf8ef" roughness={0.9} />
          </mesh>
          <H position={[0, 0.48, 0]} center distanceFactor={8.5} zIndexRange={[8, 0]} pointerEvents="none">
            <span ref={(el) => void (spans.current[i] = el)} className="textbit" style={{ visibility: "hidden" }}>
              {words[i]}
            </span>
          </H>
        </group>
      ))}
    </group>
  );
}

/* ------------------------------------------------------------------ phone -- */

function Phone({ chat, step }: { chat: ReactNode; step: number }) {
  const ref = useRef<THREE.Group>(null);
  const clock = useStepClock();
  useFrame((state) => {
    const g = ref.current;
    if (!g) return;
    const t = state.clock.elapsedTime - clock.start.current;
    // a small lift when the answer arrives
    const hop = step === 10 && !clock.reduced && t > 0.9 && t < 1.5 ? Math.sin(((t - 0.9) / 0.6) * Math.PI) * 0.1 : 0;
    g.position.y = 2.4 + hop;
  });
  return (
    <group position={[ST.answer, 0, 0]}>
      <mesh position={[0, 0.04, 0]} castShadow receiveShadow>
        <cylinderGeometry args={[0.7, 0.75, 0.08, 40]} />
        <meshStandardMaterial color="#cbd5e1" roughness={0.5} metalness={0.2} />
      </mesh>
      <mesh position={[0, 0.42, -0.1]} rotation={[-0.12, 0, 0]} castShadow>
        <boxGeometry args={[0.2, 0.75, 0.1]} />
        <meshStandardMaterial color="#94a3b8" roughness={0.4} metalness={0.4} />
      </mesh>
      <group ref={ref} rotation={[0, -0.15, 0]}>
        <RoundedBox args={[2.1, 3.3, 0.14]} radius={0.2} smoothness={4} castShadow>
          <meshStandardMaterial color="#1e293b" roughness={0.3} metalness={0.3} />
        </RoundedBox>
        <H position={[0, 0, 0.075]} transform distanceFactor={3.05} zIndexRange={[6, 0]}>
          <div className="phone">
            <div className="phone__bar">Assistant</div>
            <div className="phone__chat">{chat}</div>
          </div>
        </H>
      </group>
    </group>
  );
}
